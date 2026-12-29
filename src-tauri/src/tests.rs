use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use uuid::Uuid;

use crate::ocr::{OcrError, OcrProvider};
use crate::vault::attachments::SaveAttachmentPayload;
use crate::vault::{
    sha256_hex, CreateNotePayload, NullablePatch, SaveNotePayload, SaveYjsStatePayload,
    UpdateNoteMetadataPayload, VaultError, VaultState,
};

struct TempEnv {
    base: PathBuf,
    vault_dir: PathBuf,
    data_dir: PathBuf,
}

impl TempEnv {
    fn new() -> Self {
        let base = std::env::temp_dir().join(format!("linknote-test-{}", Uuid::new_v4()));
        let vault_dir = base.join("vault");
        let data_dir = base.join("index");
        fs::create_dir_all(&vault_dir).unwrap();
        fs::create_dir_all(&data_dir).unwrap();
        Self {
            base,
            vault_dir,
            data_dir,
        }
    }

    fn open(&self) -> VaultState {
        VaultState::open_with_data_dir(&self.vault_dir, &self.data_dir).unwrap()
    }
}

impl Drop for TempEnv {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

fn save(
    vault: &mut VaultState,
    file_path: &str,
    content: &str,
    expected_hash: Option<String>,
) -> crate::vault::SaveNoteResult {
    vault
        .save_note(SaveNotePayload {
            vault_id: None,
            file_path: file_path.to_string(),
            title: None,
            content: content.to_string(),
            expected_hash,
        })
        .unwrap()
}

fn nfd_gido() -> String {
    // 기 = U+1100 U+1175, 도 = U+1103 U+1169
    "\u{1100}\u{1175}\u{1103}\u{1169}".to_string()
}

#[test]
fn korean_fts_search_finds_prefix_substring_and_orders_titles() {
    let env = TempEnv::new();
    let mut vault = env.open();

    save(
        &mut vault,
        "기도제목.md",
        "# 기도제목\n\n매일 기도하고 선교회를 위해 기도한다.",
        None,
    );
    save(
        &mut vault,
        "오늘의 기도제목.md",
        "# 오늘의 기도제목\n\n본문",
        None,
    );
    save(&mut vault, "기도.md", "# 기도\n\n본문", None);
    save(&mut vault, "선교회.md", "# 선교회\n\n함께 모인다.", None);
    save(
        &mut vault,
        "nfd.md",
        &format!("# {}\n\n정규화 시험", nfd_gido()),
        None,
    );
    save(
        &mut vault,
        "body.md",
        "# 회의록\n\n예배 후에 기도회를 진행한다.",
        None,
    );

    let results = vault.search_notes("기도").unwrap();
    assert!(!results.is_empty());
    assert_eq!(results[0].title, "기도");
    assert_eq!(results[0].rank, 0.0);

    let prefix = results
        .iter()
        .find(|r| r.title == "기도제목")
        .expect("prefix title match");
    let contains = results
        .iter()
        .find(|r| r.title == "오늘의 기도제목")
        .expect("contains title match");
    assert!(prefix.rank < contains.rank);

    let body_hit = results
        .iter()
        .find(|r| r.file_path == "body.md")
        .expect("body word/prefix match via FTS5");
    assert!(body_hit.snippet.contains("기도회"));

    // NFD query and NFD-stored title normalize to NFC.
    let nfd_results = vault.search_notes(&nfd_gido()).unwrap();
    let nfd_titles: Vec<_> = nfd_results.iter().map(|r| r.title.as_str()).collect();
    assert!(nfd_titles.contains(&"기도"));
    assert!(nfd_titles.contains(&"기도제목"));
    assert!(nfd_titles.contains(&"오늘의 기도제목"));

    // Infix substring (선교회 contains 교회) is found even though it is not a
    // token prefix.
    let church_results = vault.search_notes("교회").unwrap();
    assert!(church_results
        .iter()
        .any(|r| r.file_path == "선교회.md"));
    assert!(church_results
        .iter()
        .any(|r| r.file_path == "기도제목.md"));
    assert!(church_results
        .iter()
        .all(|r| r.snippet.contains("교회") || r.title.contains("교회")));

    assert!(vault.search_notes("없는단어xyz").unwrap().is_empty());
}

#[test]
fn save_writes_linknote_id_uuid_and_preserves_unknown_frontmatter() {
    let env = TempEnv::new();
    let mut vault = env.open();

    let first = save(&mut vault, "note.md", "# Hello\n\nBody", None);
    assert!(!first.conflict);
    let parsed_id = Uuid::parse_str(&first.note.id).expect("app-created note has UUID id");

    let on_disk = fs::read_to_string(env.vault_dir.join("note.md")).unwrap();
    assert!(on_disk.starts_with("---\n"));
    assert!(on_disk.contains(&format!("linknote_id: \"{parsed_id}\"")));
    assert!(on_disk.ends_with("# Hello\n\nBody"));
    assert_eq!(first.note.content_hash, sha256_hex(on_disk.as_bytes()));

    let second = save(
        &mut vault,
        "note.md",
        "# Hello again\n\nChanged",
        Some(first.note.content_hash.clone()),
    );
    assert_eq!(second.note.id, first.note.id);
    let on_disk_2 = fs::read_to_string(env.vault_dir.join("note.md")).unwrap();
    assert!(on_disk_2.contains(&format!("linknote_id: \"{parsed_id}\"")));
    assert_eq!(second.note.content_hash, sha256_hex(on_disk_2.as_bytes()));

    // Reading an existing note without frontmatter does not modify the file.
    let existing_raw = "# Existing note\n\nplain markdown\n";
    let existing_path = env.vault_dir.join("existing.md");
    fs::write(&existing_path, existing_raw).unwrap();
    let read = vault.read_note("existing.md").unwrap();
    assert!(read.meta.id.starts_with("path:"));
    assert_eq!(read.content, "# Existing note\n\nplain markdown\n");
    assert_eq!(fs::read_to_string(&existing_path).unwrap(), existing_raw);

    // First save assigns a permanent UUID while preserving body content.
    let saved_existing = save(
        &mut vault,
        "existing.md",
        &read.content,
        Some(read.meta.content_hash.clone()),
    );
    assert!(Uuid::parse_str(&saved_existing.note.id).is_ok());
    assert_ne!(saved_existing.note.id, read.meta.id);
    let existing_after = fs::read_to_string(&existing_path).unwrap();
    assert!(existing_after.contains(&format!("linknote_id: \"{}\"", saved_existing.note.id)));
    let reread = vault.read_note("existing.md").unwrap();
    assert_eq!(reread.meta.id, saved_existing.note.id);

    // Unknown frontmatter fields and existing UUID survive a save.
    let custom_uuid = "11111111-1111-4111-8111-111111111111";
    let custom_path = env.vault_dir.join("custom.md");
    fs::write(
        &custom_path,
        format!("---\nlinknote_id: \"{custom_uuid}\"\ncustom_field: keep-me\ntitle: \"Custom Title\"\n---\nold body"),
    )
    .unwrap();
    let custom_read = vault.read_note("custom.md").unwrap();
    assert_eq!(custom_read.meta.id, custom_uuid);
    assert_eq!(custom_read.meta.title, "Custom Title");
    let custom_saved = save(
        &mut vault,
        "custom.md",
        "new body",
        Some(custom_read.meta.content_hash),
    );
    assert_eq!(custom_saved.note.id, custom_uuid);
    assert_eq!(custom_saved.note.title, "Custom Title");
    let custom_after = fs::read_to_string(&custom_path).unwrap();
    assert!(custom_after.contains("custom_field: keep-me"));
    assert!(custom_after.contains(&format!("linknote_id: \"{custom_uuid}\"")));
    assert!(custom_after.ends_with("new body"));
    assert!(!custom_after.contains("old body"));
}

#[test]
fn atomic_save_detects_conflicts_and_leaves_no_temp_files() {
    let env = TempEnv::new();
    let mut vault = env.open();

    let created = save(&mut vault, "conflict.md", "# Original", None);
    let target = env.vault_dir.join("conflict.md");
    let external_raw = "# External edit\n\nexternal";
    fs::write(&target, external_raw).unwrap();

    let conflict = vault
        .save_note(SaveNotePayload {
            vault_id: None,
            file_path: "conflict.md".into(),
            title: None,
            content: "# My draft".into(),
            expected_hash: Some(created.note.content_hash.clone()),
        })
        .unwrap();
    assert!(conflict.conflict);
    assert_eq!(conflict.note.content_hash, sha256_hex(external_raw.as_bytes()));
    assert_eq!(fs::read_to_string(&target).unwrap(), external_raw);

    let reread = vault.read_note("conflict.md").unwrap();
    assert_eq!(reread.content, external_raw);

    let saved = save(
        &mut vault,
        "conflict.md",
        "# Resolved",
        Some(reread.meta.content_hash.clone()),
    );
    assert!(!saved.conflict);
    let final_disk = fs::read_to_string(&target).unwrap();
    assert!(final_disk.ends_with("# Resolved"));
    assert_eq!(saved.note.content_hash, sha256_hex(final_disk.as_bytes()));

    // Index database is stored outside the vault root.
    assert!(!vault.db_path().starts_with(&env.vault_dir));
    assert!(vault.db_path().starts_with(&env.data_dir));

    let leftovers: Vec<String> = fs::read_dir(&env.vault_dir)
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().to_string())
        .filter(|name| name.ends_with(".tmp") || name.ends_with(".db"))
        .collect();
    assert!(leftovers.is_empty(), "unexpected temp/index files: {leftovers:?}");
}

#[test]
fn backlinks_preserve_duplicate_links_and_refresh_after_edit() {
    let env = TempEnv::new();
    let mut vault = env.open();

    let target = save(&mut vault, "회의록.md", "# 회의록\n\n결정 사항", None);
    let source = save(
        &mut vault,
        "source.md",
        "# Source\n\n[[회의록]] first [[회의록|alias]] second [[회의록]]",
        None,
    );

    let backlinks = vault.get_backlinks(&target.note.id).unwrap();
    assert_eq!(backlinks.len(), 3);
    assert_eq!(
        backlinks.iter().map(|b| b.position).collect::<Vec<_>>(),
        vec![0, 1, 2]
    );
    assert!(backlinks.iter().all(|b| b.target_text == "회의록"));
    assert!(backlinks
        .iter()
        .all(|b| b.source_note_id == source.note.id && b.source_file_path == "source.md"));
    assert!(backlinks.iter().all(|b| b.source_title == "Source"));

    let edited = save(
        &mut vault,
        "source.md",
        "# Source\n\none link left [[회의록|alias]]",
        Some(source.note.content_hash.clone()),
    );
    let backlinks_after = vault.get_backlinks(&target.note.id).unwrap();
    assert_eq!(backlinks_after.len(), 1);
    assert_eq!(backlinks_after[0].position, 0);
    assert_eq!(backlinks_after[0].target_text, "회의록");
    assert_eq!(edited.note.id, source.note.id);

    // Duplicate titles are ambiguous and only resolve with a relative path.
    let a = save(&mut vault, "a/같은제목.md", "# 같은제목", None);
    let b = save(&mut vault, "b/같은제목.md", "# 같은제목", None);
    save(&mut vault, "ambiguous.md", "[[같은제목]]", None);
    assert!(vault.get_backlinks(&a.note.id).unwrap().is_empty());
    assert!(vault.get_backlinks(&b.note.id).unwrap().is_empty());

    save(&mut vault, "pathlink.md", "[[b/같은제목]]", None);
    let b_links = vault.get_backlinks(&b.note.id).unwrap();
    assert_eq!(b_links.len(), 1);
    assert_eq!(b_links[0].source_file_path, "pathlink.md");
    assert!(vault.get_backlinks(&a.note.id).unwrap().is_empty());
}

#[test]
fn blocks_path_traversal_and_symlink_escape() {
    let env = TempEnv::new();
    let mut vault = env.open();

    let outside_dir = env.base.join("outside");
    fs::create_dir_all(&outside_dir).unwrap();
    let outside_file = outside_dir.join("outside.md");
    fs::write(&outside_file, "secret outside").unwrap();

    let absolute = outside_file.to_string_lossy().to_string();
    assert!(vault.read_note("../outside/outside.md").is_err());
    assert!(vault.read_note(&absolute).is_err());
    assert!(vault
        .save_note(SaveNotePayload {
            vault_id: None,
            file_path: "../evil.md".into(),
            title: None,
            content: "evil".into(),
            expected_hash: None,
        })
        .is_err());
    assert!(vault
        .save_note(SaveNotePayload {
            vault_id: None,
            file_path: "sub/../../evil.md".into(),
            title: None,
            content: "evil".into(),
            expected_hash: None,
        })
        .is_err());
    assert!(vault
        .save_note(SaveNotePayload {
            vault_id: None,
            file_path: absolute.clone(),
            title: None,
            content: "evil".into(),
            expected_hash: None,
        })
        .is_err());
    assert_eq!(fs::read_to_string(&outside_file).unwrap(), "secret outside");
    assert!(!env.base.join("evil.md").exists());

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;

        symlink(&outside_file, env.vault_dir.join("link.md")).unwrap();
        assert!(vault.read_note("link.md").is_err());
        assert!(vault
            .save_note(SaveNotePayload {
                vault_id: None,
                file_path: "link.md".into(),
                title: None,
                content: "pwn".into(),
                expected_hash: None,
            })
            .is_err());
        assert_eq!(fs::read_to_string(&outside_file).unwrap(), "secret outside");

        symlink(&outside_dir, env.vault_dir.join("linkdir")).unwrap();
        assert!(vault.read_note("linkdir/outside.md").is_err());
        assert!(vault
            .save_note(SaveNotePayload {
                vault_id: None,
                file_path: "linkdir/new.md".into(),
                title: None,
                content: "pwn".into(),
                expected_hash: None,
            })
            .is_err());
        assert!(!outside_dir.join("new.md").exists());
        assert_eq!(fs::read_to_string(&outside_file).unwrap(), "secret outside");
    }

    // A regular note inside the vault still works.
    let ok = save(&mut vault, "nested/ok.md", "# OK", None);
    let read = vault.read_note("nested/ok.md").unwrap();
    assert_eq!(read.meta.id, ok.note.id);
    assert_eq!(read.content, "# OK");
}

#[test]
fn incremental_reindex_rebuilds_after_external_changes_deletes_and_db_loss() {
    let env = TempEnv::new();
    let mut vault = env.open();

    save(&mut vault, "keep.md", "# Keep\n\n기도 내용", None);
    save(&mut vault, "remove.md", "# Remove\n\n사라질 노트", None);
    assert_eq!(vault.list_notes().unwrap().len(), 2);

    // External edit is picked up incrementally once sync_index() runs (search_notes no longer full-scans).
    fs::write(env.vault_dir.join("keep.md"), "# Keep\n\n새로운 말씀").unwrap();
    vault.sync_index().unwrap();
    assert!(vault.search_notes("새로운").unwrap().iter().any(|r| r.file_path == "keep.md"));

    // External deletion removes the note and its index rows after incremental sync.
    fs::remove_file(env.vault_dir.join("remove.md")).unwrap();
    vault.sync_index().unwrap();
    assert_eq!(vault.search_notes("사라질").unwrap().len(), 0);
    assert_eq!(vault.list_notes().unwrap().len(), 1);

    // Drop the vault and delete the derived index database; reopening rebuilds
    // identical search and backlink data from Markdown files alone.
    save(&mut vault, "linker.md", "# Linker\n\n[[keep]]", None);
    let db_path = vault.db_path().to_path_buf();
    drop(vault);
    let _ = fs::remove_file(&db_path);
    let _ = fs::remove_file(db_path.with_extension("db-wal"));
    let _ = fs::remove_file(db_path.with_extension("db-shm"));

    let mut reopened = env.open();
    assert_eq!(reopened.note_count().unwrap(), 2);
    let results = reopened.search_notes("말씀").unwrap();
    assert_eq!(results.len(), 1);
    assert_eq!(results[0].file_path, "keep.md");
    let notes = reopened.list_notes().unwrap();
    let keep = notes.iter().find(|n| n.file_path == "keep.md").unwrap();
    let backlinks = reopened.get_backlinks(&keep.id).unwrap();
    assert_eq!(backlinks.len(), 1);
    assert_eq!(backlinks[0].source_file_path, "linker.md");

    // Invalid vault root is rejected.
    let missing = env.base.join("missing");
    assert!(matches!(
        VaultState::open_with_data_dir(Path::new(&missing), &env.data_dir),
        Err(VaultError::InvalidPath(_))
    ));
}

#[test]
fn trigram_korean_compound_search_and_metadata_caching() {
    let env = TempEnv::new();
    let mut vault = env.open();

    save(
        &mut vault,
        "사역/캠퍼스.md",
        "---\nstatus: \"진행중\"\ndue_date: \"2026-12-20\"\nassignee: \"김간사\"\ntags: [\"전도\", \"캠퍼스\"]\ncustom_note: keep\n---\n# 캠퍼스 문서\n\n내년 선교사역계획 초안을 정리합니다.\n",
        None,
    );
    save(
        &mut vault,
        "기도/중보.md",
        "# 중보\n\n금요 기도회 안내",
        None,
    );

    // Both 2-char substring ("사역") and 3-char trigram ("교사역") match "선교사역계획".
    let two_char = vault.search_notes("사역").unwrap();
    assert_eq!(two_char.len(), 1);
    assert_eq!(two_char[0].file_path, "사역/캠퍼스.md");

    let three_char = vault.search_notes("교사역").unwrap();
    assert_eq!(three_char.len(), 1);
    assert_eq!(three_char[0].file_path, "사역/캠퍼스.md");

    // Folders and note_metadata are cached in SQLite.
    let folders = vault.list_folders().unwrap();
    assert_eq!(folders, vec!["기도".to_string(), "사역".to_string()]);

    let meta_list = vault.list_note_metadata(Some("사역")).unwrap();
    assert_eq!(meta_list.len(), 1);
    assert_eq!(meta_list[0].status, "진행중");
    assert_eq!(meta_list[0].due_date.as_deref(), Some("2026-12-20"));
    assert_eq!(meta_list[0].assignee.as_deref(), Some("김간사"));
    assert_eq!(meta_list[0].tags, vec!["전도".to_string(), "캠퍼스".to_string()]);

    // Updating metadata updates frontmatter + SQLite cache while preserving unknown fields & body.
    let updated = vault
        .update_note_metadata(UpdateNoteMetadataPayload {
            vault_id: None,
            file_path: "사역/캠퍼스.md".into(),
            title: None,
            status: Some("완료".into()),
            due_date: NullablePatch::Set("2026-12-25".into()),
            assignee: NullablePatch::Set("이리더".into()),
            tags: Some(vec!["완료".into(), "사역".into()]),
            expected_hash: None,
        })
        .unwrap();
    assert_eq!(updated.status, "완료");
    assert_eq!(updated.due_date.as_deref(), Some("2026-12-25"));
    assert_eq!(updated.assignee.as_deref(), Some("이리더"));

    let on_disk = fs::read_to_string(env.vault_dir.join("사역/캠퍼스.md")).unwrap();
    assert!(on_disk.contains("custom_note: keep"));
    assert!(on_disk.contains("내년 선교사역계획 초안을 정리합니다."));
}

struct MockOcrProvider {
    text: String,
}

impl OcrProvider for MockOcrProvider {
    fn provider_name(&self) -> &'static str {
        "mock"
    }

    fn extract_text(&self, _file_path: &Path) -> Result<String, OcrError> {
        Ok(self.text.clone())
    }
}

#[test]
fn saves_attachments_inside_note_folder_and_indexes_background_ocr() {
    let env = TempEnv::new();
    let provider = Arc::new(MockOcrProvider {
        text: "청년선교대회 안내문 2026년 12월".to_string(),
    });
    let mut vault = VaultState::open_with_ocr(&env.vault_dir, &env.data_dir, provider).unwrap();

    save(&mut vault, "선교회/회의.md", "# 회의\n\n포스터 첨부", None);

    // Path traversal via note_file_path must be rejected.
    assert!(vault
        .save_attachment(SaveAttachmentPayload {
            vault_id: None,
            note_file_path: "../evil.md".into(),
            file_name: "poster.png".into(),
            bytes: vec![1, 2, 3],
        })
        .is_err());

    let saved = vault
        .save_attachment(SaveAttachmentPayload {
            vault_id: None,
            note_file_path: "선교회/회의.md".into(),
            file_name: "../../poster.png".into(),
            bytes: b"fake-png-bytes".to_vec(),
        })
        .unwrap();

    // Must live inside the note's folder (선교회/assets/...), NOT root assets/.
    assert!(saved.rel_path.starts_with("선교회/assets/poster-"));
    assert!(saved.markdown_link.starts_with("assets/poster-"));
    assert!(env.vault_dir.join(&saved.rel_path).exists());
    assert!(!env.vault_dir.join("assets").exists());

    // Wait briefly for the background OcrWorker thread to index the OCR text.
    let mut found_ocr = false;
    for _ in 0..40 {
        let list = vault.list_attachments(Some("선교회")).unwrap();
        // The worker commits status before updating the separate search index.
        if list.first().map(|a| a.ocr_status.as_str()) == Some("done")
            && !vault.search_notes("청년선교대회").unwrap().is_empty()
        {
            found_ocr = true;
            break;
        }
        thread::sleep(Duration::from_millis(25));
    }
    assert!(found_ocr, "background OCR worker did not finish in time");

    let hits = vault.search_notes("청년선교대회").unwrap();
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].file_path, "선교회/회의.md");
    assert!(hits[0].snippet.contains("[첨부 OCR]"));
}

#[test]
fn rename_note_updates_backlinks_and_preserves_aliases() {
    let env = TempEnv::new();
    let mut vault = env.open();

    let target = save(&mut vault, "사역/구 계획.md", "# 구 계획\n\n내용", None);
    save(
        &mut vault,
        "회의록.md",
        "# 회의록\n\n참고 [[구 계획]] 그리고 [[구 계획|요약본]] 그리고 [[사역/구 계획]]",
        None,
    );

    let renamed = vault.rename_note("사역/구 계획.md", "새 사역 계획").unwrap();
    assert_eq!(renamed.note.file_path, "사역/새 사역 계획.md");
    assert_eq!(renamed.note.title, "새 사역 계획");
    assert_eq!(renamed.updated_backlink_count, 3);
    assert!(!env.vault_dir.join("사역/구 계획.md").exists());
    assert!(env.vault_dir.join("사역/새 사역 계획.md").exists());

    let renamed_doc = vault.read_note("사역/새 사역 계획.md").unwrap();
    assert_eq!(renamed_doc.content, "# 새 사역 계획\n\n내용");

    let ref_doc = vault.read_note("회의록.md").unwrap();
    assert!(ref_doc.content.contains("[[새 사역 계획]]"));
    assert!(ref_doc.content.contains("[[새 사역 계획|요약본]]"));
    assert!(ref_doc.content.contains("[[사역/새 사역 계획]]"));

    let backlinks = vault.get_backlinks(&target.note.id).unwrap();
    assert_eq!(backlinks.len(), 3);
}

#[test]
fn create_note_never_overwrites_existing_note_on_repeated_same_title() {
    let env = TempEnv::new();
    let mut vault = env.open();

    // Create first "새 노트" and write important body content
    let first = vault
        .create_note(CreateNotePayload {
            vault_id: Some(vault.vault_id().to_string()),
            folder_path: Some("Inbox".into()),
            title: "새 노트".into(),
            content: Some("# 새 노트\n\n절대 사라지면 안 되는 첫 번째 메모".into()),
        })
        .unwrap();
    assert_eq!(first.meta.file_path, "Inbox/새 노트.md");
    assert_eq!(first.meta.title, "새 노트");

    // Pressing Cmd+N again in the same folder must NOT overwrite Inbox/새 노트.md
    let second = vault
        .create_note(CreateNotePayload {
            vault_id: Some(vault.vault_id().to_string()),
            folder_path: Some("Inbox".into()),
            title: "새 노트".into(),
            content: None,
        })
        .unwrap();
    assert_eq!(second.meta.file_path, "Inbox/새 노트 2.md");
    assert_eq!(second.meta.title, "새 노트 2");
    assert_ne!(second.meta.id, first.meta.id);

    let third = vault
        .create_note(CreateNotePayload {
            vault_id: Some(vault.vault_id().to_string()),
            folder_path: Some("Inbox".into()),
            title: "새 노트".into(),
            content: None,
        })
        .unwrap();
    assert_eq!(third.meta.file_path, "Inbox/새 노트 3.md");

    // First note's body must remain completely intact!
    let reread_first = vault.read_note("Inbox/새 노트.md").unwrap();
    assert!(reread_first
        .content
        .contains("절대 사라지면 안 되는 첫 번째 메모"));
}

#[test]
fn body_and_title_saves_preserve_all_existing_frontmatter_metadata() {
    let env = TempEnv::new();
    let mut vault = env.open();

    let initial_raw = "---\nstatus: \"진행중\"\ndue_date: \"2026-12-31\"\nassignee: \"박간사\"\ntags: [\"선교\", \"중요\"]\ncustom_yaml: \"preserve-me\"\n---\n# 원래 제목\n\n초기 본문";
    let created = save(&mut vault, "회의록/문서.md", initial_raw, None);

    // Simulate read_note (strips frontmatter) followed by body+title save (Critical 02 scenario)
    let read_doc = vault.read_note("회의록/문서.md").unwrap();
    assert!(!read_doc.content.contains("custom_yaml"));

    let saved = vault
        .save_note(SaveNotePayload {
            vault_id: Some(vault.vault_id().to_string()),
            file_path: "회의록/문서.md".into(),
            title: Some("수정된 제목".into()),
            content: "# 수정된 제목\n\n본문만 수정했습니다.".into(),
            expected_hash: Some(created.note.content_hash),
        })
        .unwrap();
    assert!(!saved.conflict);
    assert_eq!(saved.note.title, "수정된 제목");

    // Even if a caller passes partial frontmatter (e.g. title only), existing keys survive
    let saved2 = vault
        .save_note(SaveNotePayload {
            vault_id: Some(vault.vault_id().to_string()),
            file_path: "회의록/문서.md".into(),
            title: None,
            content: "---\ntitle: \"최종 제목\"\n---\n# 최종 제목\n\n두 번째 본문 수정".into(),
            expected_hash: Some(saved.note.content_hash),
        })
        .unwrap();
    assert!(!saved2.conflict);

    let on_disk = fs::read_to_string(env.vault_dir.join("회의록/문서.md")).unwrap();
    assert!(on_disk.contains("status: \"진행중\""));
    assert!(on_disk.contains("due_date: \"2026-12-31\""));
    assert!(on_disk.contains("assignee: \"박간사\""));
    assert!(on_disk.contains("tags: [\"선교\", \"중요\"]"));
    assert!(on_disk.contains("custom_yaml: \"preserve-me\""));
    assert!(on_disk.contains("두 번째 본문 수정"));

    let meta_rows = vault.list_note_metadata(Some("회의록")).unwrap();
    assert_eq!(meta_rows.len(), 1);
    assert_eq!(meta_rows[0].status, "진행중");
    assert_eq!(meta_rows[0].due_date.as_deref(), Some("2026-12-31"));
    assert_eq!(meta_rows[0].assignee.as_deref(), Some("박간사"));
    assert_eq!(meta_rows[0].tags, vec!["선교".to_string(), "중요".to_string()]);
}

#[test]
fn rejects_stale_vault_id_writes_and_persists_yjs_binary_state() {
    let env = TempEnv::new();
    let vault_a_dir = env.base.join("vault_a");
    let vault_b_dir = env.base.join("vault_b");
    fs::create_dir_all(&vault_a_dir).unwrap();
    fs::create_dir_all(&vault_b_dir).unwrap();

    let mut vault_a = VaultState::open_with_data_dir(&vault_a_dir, &env.data_dir).unwrap();
    let vault_a_id = vault_a.vault_id().to_string();
    let doc_a = vault_a
        .create_note(CreateNotePayload {
            vault_id: Some(vault_a_id.clone()),
            folder_path: None,
            title: "공유노트".into(),
            content: Some("# 공유노트\n\nVault A 본문".into()),
        })
        .unwrap();

    // Persist Yjs binary snapshot in Vault A's sync.db
    vault_a
        .save_yjs_state(SaveYjsStatePayload {
            vault_id: Some(vault_a_id.clone()),
            note_id: doc_a.meta.id.clone(),
            state_blob: vec![1, 2, 3, 4, 5],
            last_exported_hash: Some(doc_a.meta.content_hash.clone()),
        })
        .unwrap();
    drop(vault_a);

    // Switch to Vault B: any stale write carrying Vault A's vault_id MUST be rejected!
    let mut vault_b = VaultState::open_with_data_dir(&vault_b_dir, &env.data_dir).unwrap();
    assert_ne!(vault_b.vault_id(), vault_a_id);

    let stale_save = vault_b.save_note(SaveNotePayload {
        vault_id: Some(vault_a_id.clone()),
        file_path: "공유노트.md".into(),
        title: Some("오염 시도".into()),
        content: "Vault A의 늦은 원격 콜백".into(),
        expected_hash: None,
    });
    assert!(matches!(stale_save, Err(VaultError::VaultMismatch { .. })));
    assert!(!vault_b_dir.join("공유노트.md").exists());

    let stale_create = vault_b.create_note(CreateNotePayload {
        vault_id: Some(vault_a_id.clone()),
        folder_path: None,
        title: "오염 생성".into(),
        content: None,
    });
    assert!(matches!(stale_create, Err(VaultError::VaultMismatch { .. })));
    assert_eq!(vault_b.note_count().unwrap(), 0);

    // Reopen Vault A and verify Yjs binary state survived independently
    let vault_a_reopened = VaultState::open_with_data_dir(&vault_a_dir, &env.data_dir).unwrap();
    let loaded_yjs = vault_a_reopened
        .load_yjs_state(Some(&vault_a_id), &doc_a.meta.id)
        .unwrap()
        .expect("persisted Yjs state");
    assert_eq!(loaded_yjs.state_blob, vec![1, 2, 3, 4, 5]);
    assert_eq!(
        loaded_yjs.last_exported_hash.as_deref(),
        Some(doc_a.meta.content_hash.as_str())
    );
}

#[test]
fn medium_15_search_does_not_rescan_disk_and_supports_pagination() {
    let env = TempEnv::new();
    let mut vault = env.open();

    for i in 1..=5 {
        save(
            &mut vault,
            &format!("노트{i}.md"),
            &format!("# 노트 {i}\n\n선교사역 회의 자료 {i}"),
            None,
        );
    }

    // Write a new file directly on disk WITHOUT calling sync_index().
    // search_notes must query SQLite only and NOT re-scan the filesystem.
    fs::write(
        env.vault_dir.join("unindexed.md"),
        "# 미색인\n\n선교사역 미색인키워드",
    )
    .unwrap();
    assert!(vault.search_notes("미색인키워드").unwrap().is_empty());

    // After explicit sync_index(), it becomes searchable.
    vault.sync_index().unwrap();
    assert_eq!(vault.search_notes("미색인키워드").unwrap().len(), 1);

    // Paginated search respects limit & offset.
    let page1 = vault.search_notes_paginated("선교사역", 2, 0).unwrap();
    let page2 = vault.search_notes_paginated("선교사역", 2, 2).unwrap();
    let page3 = vault.search_notes_paginated("선교사역", 2, 4).unwrap();
    assert_eq!(page1.len(), 2);
    assert_eq!(page2.len(), 2);
    assert_eq!(page3.len(), 2);
    assert_ne!(page1[0].file_path, page2[0].file_path);
    assert_ne!(page2[0].file_path, page3[0].file_path);
}

#[test]
fn medium_19_metadata_patch_distinguishes_omitted_vs_explicit_null_clear() {
    let env = TempEnv::new();
    let mut vault = env.open();

    save(
        &mut vault,
        "사역/일정.md",
        "---\nstatus: \"진행중\"\ndue_date: \"2026-12-30\"\ndate: \"2026-12-30\"\nassignee: \"김간사\"\ntags: [\"사역\"]\n---\n# 일정\n\n본문 유지",
        None,
    );

    // 1. Omitting dueDate & assignee in JSON leaves both fields untouched (Unchanged).
    let omit_payload: UpdateNoteMetadataPayload = serde_json::from_str(
        r#"{"filePath": "사역/일정.md", "status": "완료"}"#,
    )
    .unwrap();
    let after_omit = vault.update_note_metadata(omit_payload).unwrap();
    assert_eq!(after_omit.status, "완료");
    assert_eq!(after_omit.due_date.as_deref(), Some("2026-12-30"));
    assert_eq!(after_omit.assignee.as_deref(), Some("김간사"));

    // 2. Sending explicit null clears due_date (including legacy `date`) and assignee from disk & SQLite.
    let clear_payload: UpdateNoteMetadataPayload = serde_json::from_str(
        r#"{"filePath": "사역/일정.md", "dueDate": null, "assignee": null}"#,
    )
    .unwrap();
    let after_clear = vault.update_note_metadata(clear_payload).unwrap();
    assert_eq!(after_clear.status, "완료");
    assert_eq!(after_clear.due_date, None);
    assert_eq!(after_clear.assignee, None);

    let on_disk = fs::read_to_string(env.vault_dir.join("사역/일정.md")).unwrap();
    assert!(!on_disk.contains("due_date:"));
    assert!(!on_disk.contains("\ndate:"));
    assert!(!on_disk.contains("assignee:"));
    assert!(on_disk.contains("본문 유지"));

    // SQLite metadata cache also reflects cleared values.
    let cached = vault.list_note_metadata(Some("사역")).unwrap();
    assert_eq!(cached.len(), 1);
    assert_eq!(cached[0].due_date, None);
    assert_eq!(cached[0].assignee, None);
}

#[test]
fn high_10_metadata_update_returns_fresh_content_hash_for_consecutive_body_save() {
    let env = TempEnv::new();
    let mut vault = env.open();

    let created = save(
        &mut vault,
        "사역/연속편집.md",
        "---\nstatus: \"대기\"\n---\n# 연속편집\n\n초기 본문",
        None,
    );
    let initial_hash = created.note.content_hash.clone();

    let meta_res = vault
        .update_note_metadata(UpdateNoteMetadataPayload {
            vault_id: None,
            file_path: "사역/연속편집.md".into(),
            title: None,
            status: Some("진행중".into()),
            due_date: NullablePatch::Unchanged,
            assignee: NullablePatch::Set("김간사".into()),
            tags: None,
            expected_hash: Some(initial_hash.clone()),
        })
        .unwrap();

    assert_ne!(meta_res.content_hash, initial_hash);
    assert!(!meta_res.content_hash.is_empty());

    // Immediately saving the body with meta_res.content_hash succeeds without conflict!
    let save_res = vault
        .save_note(SaveNotePayload {
            vault_id: None,
            file_path: "사역/연속편집.md".into(),
            title: None,
            content: "# 연속편집\n\n본문 추가 수정".into(),
            expected_hash: Some(meta_res.content_hash),
        })
        .unwrap();
    assert!(!save_res.conflict);
}

#[test]
fn high_13_sync_paths_updates_only_changed_documents_incrementally() {
    let env = TempEnv::new();
    let mut vault = env.open();

    save(&mut vault, "a.md", "# A\n\n원본 A", None);
    save(&mut vault, "b.md", "# B\n\n원본 B", None);

    // Externally edit a.md and delete b.md on disk
    fs::write(env.vault_dir.join("a.md"), "# A\n\n증분 갱신된 A [[c]]").unwrap();
    fs::remove_file(env.vault_dir.join("b.md")).unwrap();
    fs::write(env.vault_dir.join("c.md"), "# C\n\n새로 추가된 C").unwrap();

    let synced = vault
        .sync_paths(&["a.md".into(), "b.md".into(), "c.md".into()])
        .unwrap();
    assert_eq!(synced.updated.len(), 2);
    assert_eq!(synced.removed_paths, vec!["b.md".to_string()]);
    assert_eq!(vault.note_count().unwrap(), 2);
    assert_eq!(vault.search_notes("증분").unwrap().len(), 1);
    assert_eq!(vault.search_notes("원본 B").unwrap().len(), 0);

    // Backlink from a.md -> c.md was resolved in the same batch!
    let c_note = vault
        .list_notes()
        .unwrap()
        .into_iter()
        .find(|n| n.file_path == "c.md")
        .unwrap();
    let backlinks = vault.get_backlinks(&c_note.id).unwrap();
    assert_eq!(backlinks.len(), 1);
    assert_eq!(backlinks[0].source_file_path, "a.md");
}

#[test]
fn high_14_sqlite_upsert_preserves_attachment_fk_and_relinks_orphaned_attachments() {
    let env = TempEnv::new();
    let provider = Arc::new(MockOcrProvider {
        text: "첨부 OCR 보존 테스트".to_string(),
    });
    let mut vault = VaultState::open_with_ocr(&env.vault_dir, &env.data_dir, provider).unwrap();

    let created = save(
        &mut vault,
        "선교회/첨부테스트.md",
        "# 첨부테스트\n\n초기 본문",
        None,
    );
    let note_id = created.note.id.clone();

    let att = vault
        .save_attachment(SaveAttachmentPayload {
            vault_id: None,
            note_file_path: "선교회/첨부테스트.md".into(),
            file_name: "flyer.png".into(),
            bytes: b"png-bytes".to_vec(),
        })
        .unwrap();
    assert_eq!(att.note_id.as_deref(), Some(note_id.as_str()));

    // Wait for OCR worker to finish
    for _ in 0..40 {
        let list = vault.list_attachments(Some("선교회")).unwrap();
        if list.first().map(|a| a.ocr_status.as_str()) == Some("done") {
            break;
        }
        thread::sleep(Duration::from_millis(20));
    }

    // 1. Reading, saving, updating metadata, and renaming MUST keep attachment.note_id intact!
    let _ = vault.read_note("선교회/첨부테스트.md").unwrap();
    let saved = save(
        &mut vault,
        "선교회/첨부테스트.md",
        &format!("# 첨부테스트\n\n![포스터]({})\n\n수정됨", att.markdown_link),
        None,
    );
    assert_eq!(saved.note.id, note_id);
    let _ = vault
        .update_note_metadata(UpdateNoteMetadataPayload {
            vault_id: None,
            file_path: "선교회/첨부테스트.md".into(),
            title: None,
            status: Some("완료".into()),
            due_date: NullablePatch::Unchanged,
            assignee: NullablePatch::Unchanged,
            tags: None,
            expected_hash: Some(saved.note.content_hash),
        })
        .unwrap();

    let after_edits = vault.list_attachments(Some("선교회")).unwrap();
    assert_eq!(after_edits.len(), 1);
    assert_eq!(after_edits[0].note_id.as_deref(), Some(note_id.as_str()));

    // 2. Simulate a previously orphaned attachment (`note_id = NULL`) and verify UPSERT rebuilds link from Markdown ref!
    {
        let conn = rusqlite::Connection::open(vault.db_path()).unwrap();
        conn.execute("UPDATE attachments SET note_id = NULL", []).unwrap();
    }
    assert_eq!(vault.list_attachments(Some("선교회")).unwrap()[0].note_id, None);

    // Re-saving note triggers UPSERT + relink_orphaned_attachments_in_tx
    let _ = save(
        &mut vault,
        "선교회/첨부테스트.md",
        &format!("# 첨부테스트\n\n![포스터]({})\n\n재연결 확인", att.markdown_link),
        None,
    );
    let after_relink = vault.list_attachments(Some("선교회")).unwrap();
    assert_eq!(after_relink[0].note_id.as_deref(), Some(note_id.as_str()));
    assert_eq!(vault.search_notes("보존 테스트").unwrap().len(), 1);
}

struct SlowCancellableOcrProvider {
    started_tx: std::sync::Mutex<Option<std::sync::mpsc::Sender<()>>>,
}

impl OcrProvider for SlowCancellableOcrProvider {
    fn provider_name(&self) -> &'static str {
        "slow-cancellable"
    }

    fn extract_text(&self, _file_path: &Path) -> Result<String, OcrError> {
        thread::sleep(Duration::from_secs(5));
        Ok("never".into())
    }

    fn extract_text_with_cancel(
        &self,
        _file_path: &Path,
        cancel: &std::sync::atomic::AtomicBool,
    ) -> Result<String, OcrError> {
        if let Ok(mut guard) = self.started_tx.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(());
            }
        }
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while std::time::Instant::now() < deadline {
            if cancel.load(std::sync::atomic::Ordering::Acquire) {
                return Err(OcrError::Cancelled);
            }
            thread::sleep(Duration::from_millis(20));
        }
        Ok("completed".into())
    }
}

#[test]
fn medium_18_ocr_bounded_queue_rejects_overflow_without_blocking_and_cancels_fast() {
    let env = TempEnv::new();
    let (started_tx, started_rx) = std::sync::mpsc::channel::<()>();
    let provider = Arc::new(SlowCancellableOcrProvider {
        started_tx: std::sync::Mutex::new(Some(started_tx)),
    });

    // Queue capacity = 1 (1 active in worker + 1 buffered in sync_channel; 3rd must reject immediately)
    let mut vault =
        VaultState::open_with_ocr_capacity(&env.vault_dir, &env.data_dir, provider, 1).unwrap();
    save(&mut vault, "선교회/대용량.md", "# 대용량\n\nPDF 테스트", None);

    let first = vault
        .save_attachment(SaveAttachmentPayload {
            vault_id: None,
            note_file_path: "선교회/대용량.md".into(),
            file_name: "scan1.png".into(),
            bytes: b"img-1".to_vec(),
        })
        .unwrap();
    assert_eq!(first.ocr_status, "pending");

    // Wait until worker pulls `first` out of the 1-slot channel and enters extract_text_with_cancel
    started_rx.recv_timeout(Duration::from_secs(2)).unwrap();

    // `second` fills the 1-slot bounded sync_channel
    let second = vault
        .save_attachment(SaveAttachmentPayload {
            vault_id: None,
            note_file_path: "선교회/대용량.md".into(),
            file_name: "scan2.png".into(),
            bytes: b"img-2".to_vec(),
        })
        .unwrap();
    assert_eq!(second.ocr_status, "pending");

    // `third` overflows the bounded queue -> returns immediately without blocking, status = "failed"
    let enqueue_start = std::time::Instant::now();
    let third = vault
        .save_attachment(SaveAttachmentPayload {
            vault_id: None,
            note_file_path: "선교회/대용량.md".into(),
            file_name: "scan3.png".into(),
            bytes: b"img-3".to_vec(),
        })
        .unwrap();
    assert!(enqueue_start.elapsed() < Duration::from_millis(500));
    assert_eq!(third.ocr_status, "failed");

    // Shutting down workers cancels the 5s in-flight job immediately (< 600ms)
    let shutdown_start = std::time::Instant::now();
    vault.shutdown_workers();
    assert!(
        shutdown_start.elapsed() < Duration::from_millis(600),
        "shutdown_workers blocked too long: {:?}",
        shutdown_start.elapsed()
    );
}

#[cfg(unix)]
#[test]
fn medium_18_ocr_subprocess_timeout_and_cancel_kill_child_process() {
    use std::process::Command;
    use std::sync::atomic::{AtomicBool, Ordering};

    // 1. Subprocess exceeding timeout is killed and returns OcrError::TimedOut
    let cancel = AtomicBool::new(false);
    let mut timeout_cmd = Command::new("/bin/sleep");
    timeout_cmd.arg("5");
    let started = std::time::Instant::now();
    let res = crate::ocr::macos_vision::run_command_with_timeout_and_cancel(
        &mut timeout_cmd,
        Duration::from_millis(120),
        &cancel,
    );
    assert!(matches!(res, Err(OcrError::TimedOut(_))));
    assert!(started.elapsed() < Duration::from_secs(1));

    // 2. Subprocess cancelled mid-run is killed immediately and returns OcrError::Cancelled
    let cancel_flag = Arc::new(AtomicBool::new(false));
    let cancel_trigger = Arc::clone(&cancel_flag);
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(80));
        cancel_trigger.store(true, Ordering::Release);
    });
    let mut cancel_cmd = Command::new("/bin/sleep");
    cancel_cmd.arg("5");
    let started_cancel = std::time::Instant::now();
    let cancel_res = crate::ocr::macos_vision::run_command_with_timeout_and_cancel(
        &mut cancel_cmd,
        Duration::from_secs(5),
        &cancel_flag,
    );
    assert!(matches!(cancel_res, Err(OcrError::Cancelled)));
    assert!(started_cancel.elapsed() < Duration::from_secs(1));
}

#[cfg(unix)]
#[test]
fn medium_20_rename_rolls_back_all_files_and_index_on_mid_flight_io_error() {
    use std::os::unix::fs::PermissionsExt;

    let env = TempEnv::new();
    let mut vault = env.open();

    let target = save(&mut vault, "사역/원본계획.md", "# 원본계획\n\n핵심 사역 내용", None);
    save(
        &mut vault,
        "a_회의/메모1.md",
        "# 메모1\n\n첫 번째 링크 [[원본계획]]",
        None,
    );
    save(
        &mut vault,
        "z_잠금/메모2.md",
        "# 메모2\n\n두 번째 링크 [[원본계획|별칭]]",
        None,
    );

    let orig_target_disk = fs::read_to_string(env.vault_dir.join("사역/원본계획.md")).unwrap();
    let orig_memo1_disk = fs::read_to_string(env.vault_dir.join("a_회의/메모1.md")).unwrap();
    let orig_memo2_disk = fs::read_to_string(env.vault_dir.join("z_잠금/메모2.md")).unwrap();

    // Make `z_잠금` directory read-only (0o555): pre-flight read succeeds, `사역/새계획.md` and
    // `a_회의/메모1.md` writes succeed, then `z_잠금/메모2.md` atomic_write temp file creation fails!
    let locked_dir = env.vault_dir.join("z_잠금");
    fs::set_permissions(&locked_dir, fs::Permissions::from_mode(0o555)).unwrap();

    let rename_res = vault.rename_note("사역/원본계획.md", "새계획");

    // Restore permissions immediately so TempEnv cleanup always succeeds
    fs::set_permissions(&locked_dir, fs::Permissions::from_mode(0o755)).unwrap();

    assert!(rename_res.is_err(), "rename should fail when backlink #2 dir is read-only");

    // Verify ALL mutations were rolled back cleanly (zero partial backlinks, zero duplicate UUID files)
    assert!(!env.vault_dir.join("사역/새계획.md").exists());
    assert!(env.vault_dir.join("사역/원본계획.md").exists());
    assert_eq!(
        fs::read_to_string(env.vault_dir.join("사역/원본계획.md")).unwrap(),
        orig_target_disk
    );
    assert_eq!(
        fs::read_to_string(env.vault_dir.join("a_회의/메모1.md")).unwrap(),
        orig_memo1_disk
    );
    assert_eq!(
        fs::read_to_string(env.vault_dir.join("z_잠금/메모2.md")).unwrap(),
        orig_memo2_disk
    );

    // Journal file was cleaned up after successful rollback
    let journal_path = crate::vault::rename_journal_path_for(&env.data_dir, vault.vault_id());
    assert!(!journal_path.exists());

    // SQLite index & backlinks remain intact for the original note
    assert_eq!(vault.note_count().unwrap(), 3);
    let backlinks = vault.get_backlinks(&target.note.id).unwrap();
    assert_eq!(backlinks.len(), 2);
}

#[test]
fn medium_20_reopen_recovers_interrupted_rename_from_rollback_journal() {
    let env = TempEnv::new();
    let mut vault = env.open();

    let target = save(&mut vault, "사역/구제목.md", "# 구제목\n\n원본 본문", None);
    save(&mut vault, "회의록.md", "# 회의록\n\n참조 [[구제목]]", None);

    let vault_id = vault.vault_id().to_string();
    let orig_target_raw = fs::read_to_string(env.vault_dir.join("사역/구제목.md")).unwrap();
    let orig_ref_raw = fs::read_to_string(env.vault_dir.join("회의록.md")).unwrap();
    let orig_target_hash = sha256_hex(orig_target_raw.as_bytes());
    let orig_ref_hash = sha256_hex(orig_ref_raw.as_bytes());
    drop(vault);

    // Simulate a crash mid-rename: journal exists, new file created, backlink partially rewritten, old file gone
    let journal_path = crate::vault::rename_journal_path_for(&env.data_dir, &vault_id);
    let journal_json = serde_json::json!({
        "vault_id": vault_id,
        "old_rel": "사역/구제목.md",
        "new_rel": "사역/신제목.md",
        "old_original_content": orig_target_raw,
        "old_original_hash": orig_target_hash,
        "backlinks": [
            {
                "rel_path": "회의록.md",
                "original_content": orig_ref_raw,
                "original_hash": orig_ref_hash,
            }
        ]
    });
    fs::write(&journal_path, serde_json::to_string(&journal_json).unwrap()).unwrap();
    fs::write(env.vault_dir.join("사역/신제목.md"), "# 신제목\n\n중간 파일").unwrap();
    fs::write(env.vault_dir.join("회의록.md"), "# 회의록\n\n참조 [[신제목]]").unwrap();
    fs::remove_file(env.vault_dir.join("사역/구제목.md")).unwrap();

    // Reopening the vault MUST replay the rollback journal before indexing
    let reopened = env.open();
    assert!(!journal_path.exists());
    assert!(!env.vault_dir.join("사역/신제목.md").exists());
    assert!(env.vault_dir.join("사역/구제목.md").exists());
    assert_eq!(
        fs::read_to_string(env.vault_dir.join("회의록.md")).unwrap(),
        orig_ref_raw
    );
    assert_eq!(reopened.note_count().unwrap(), 2);
    let backlinks = reopened.get_backlinks(&target.note.id).unwrap();
    assert_eq!(backlinks.len(), 1);
    assert_eq!(backlinks[0].source_file_path, "회의록.md");
}

#[test]
fn carbon_h02_h03_h06_h07_m10_m11_delete_move_upsert_and_batch_read() {
    use crate::vault::UpsertSyncedNotePayload;

    let env = TempEnv::new();
    let mut vault = env.open();
    let vid = vault.vault_id().to_string();

    // H-03: Create note in folder A + referencing note, move to folder B -> UUID & backlink preserved!
    let created = vault
        .create_note(CreateNotePayload {
            vault_id: Some(vid.clone()),
            folder_path: Some("폴더A".into()),
            title: "이동노트".into(),
            content: Some("# 이동노트\n\n원본 본문".into()),
        })
        .unwrap();
    let ref_note = vault
        .create_note(CreateNotePayload {
            vault_id: Some(vid.clone()),
            folder_path: None,
            title: "참조자".into(),
            content: Some("# 참조자\n\n경로 링크 [[폴더A/이동노트]]".into()),
        })
        .unwrap();

    let moved = vault
        .move_note(Some(&vid), &created.meta.file_path, Some("폴더B"))
        .unwrap();
    assert_eq!(moved.meta.id, created.meta.id);
    assert_eq!(moved.meta.file_path, "폴더B/이동노트.md");
    assert!(!env.vault_dir.join("폴더A/이동노트.md").exists());
    assert!(env.vault_dir.join("폴더B/이동노트.md").exists());
    let ref_reloaded = vault.read_note(&ref_note.meta.file_path).unwrap();
    assert!(ref_reloaded.content.contains("[[폴더B/이동노트]]"));

    // H-06 & H-07: Upsert remote synced note preserving exact web `note-<uuid>` ID & metadata atomically
    let remote_id = "note-94f2670d-a7a1-4576-8a6b-159bee0d40f3";
    let synced = vault
        .upsert_synced_note(UpsertSyncedNotePayload {
            vault_id: Some(vid.clone()),
            id: remote_id.into(),
            file_path: "회의록/원격동기화.md".into(),
            title: "원격동기화".into(),
            content: "# 원격동기화\n\n동기화 본문".into(),
            status: "진행중".into(),
            due_date: Some("2026-12-31".into()),
            assignee: Some("이팀장".into()),
            tags: vec!["동기화".into()],
            updated_at: 1_700_000_000_000,
            expected_hash: None,
        })
        .unwrap();
    assert_eq!(synced.meta.id, remote_id);
    let metas = vault.list_note_metadata(Some("회의록")).unwrap();
    assert_eq!(metas.len(), 1);
    assert_eq!(metas[0].note_id, remote_id);
    assert_eq!(metas[0].status, "진행중");

    // H-07: Stale expected_hash returns VaultError::Conflict instead of creating a duplicate note
    let conflict_err = vault.upsert_synced_note(UpsertSyncedNotePayload {
        vault_id: Some(vid.clone()),
        id: remote_id.into(),
        file_path: "회의록/원격동기화.md".into(),
        title: "원격동기화".into(),
        content: "충돌 시도".into(),
        status: "완료".into(),
        due_date: None,
        assignee: None,
        tags: vec![],
        updated_at: 1_700_000_001_000,
        expected_hash: Some("stale-hash".into()),
    });
    assert!(matches!(conflict_err, Err(VaultError::Conflict(_))));

    // M-10: Batch list_note_documents returns all 3 notes in one query
    let all_docs = vault.list_note_documents().unwrap();
    assert_eq!(all_docs.len(), 3);

    // H-02: delete_note moves file to .trash and note NEVER resurrects after vault reopen
    vault
        .delete_note(Some(&vid), "폴더B/이동노트.md")
        .unwrap();
    assert!(!env.vault_dir.join("폴더B/이동노트.md").exists());
    assert!(env.vault_dir.join(".trash").exists());
    drop(vault);

    let mut reopened = env.open();
    let reopened_docs = reopened.list_note_documents().unwrap();
    assert_eq!(reopened_docs.len(), 2);
    assert!(reopened_docs.iter().all(|d| d.meta.id != created.meta.id));
}

#[test]
fn batch_read_preserves_body_and_ignores_trash_events() {
    let env = TempEnv::new();
    let body = "Cafe\u{0301} body";
    fs::write(env.vault_dir.join("local.md"), body).unwrap();
    let mut vault = env.open();
    assert_eq!(vault.list_note_documents().unwrap()[0].content, body);
    vault.delete_note(None, "local.md").unwrap();
    let trash = fs::read_dir(env.vault_dir.join(".trash"))
        .unwrap()
        .next()
        .unwrap()
        .unwrap();
    assert_eq!(fs::read_to_string(trash.path()).unwrap(), body);
    let event = format!(".trash/{}", trash.file_name().to_string_lossy());
    vault.sync_paths(&[event]).unwrap();
    assert_eq!(vault.note_count().unwrap(), 0);
}

#[test]
fn remote_move_checks_source_hash_and_preserves_local_markdown() {
    let env = TempEnv::new();
    fs::write(env.vault_dir.join("local.md"), "local content").unwrap();
    let mut vault = env.open();
    let mut payload = crate::vault::UpsertSyncedNotePayload {
        vault_id: None,
        id: Uuid::new_v4().to_string(),
        file_path: "local.md".into(),
        title: "Remote".into(),
        content: "remote".into(),
        status: "open".into(),
        due_date: None,
        assignee: None,
        tags: vec![],
        updated_at: 0,
        expected_hash: None,
    };
    let synced = vault.upsert_synced_note(payload.clone()).unwrap();
    assert_ne!(synced.meta.file_path, "local.md");
    assert_eq!(fs::read_to_string(env.vault_dir.join("local.md")).unwrap(), "local content");
    let source = env.vault_dir.join(&synced.meta.file_path);
    let edited = fs::read_to_string(&source).unwrap() + " extra";
    fs::write(&source, &edited).unwrap();
    payload.expected_hash = Some(synced.meta.content_hash);
    payload.file_path = "moved.md".into();
    assert!(matches!(vault.upsert_synced_note(payload), Err(VaultError::Conflict(_))));
    assert_eq!(fs::read_to_string(&source).unwrap(), edited);
    assert!(!env.vault_dir.join("moved.md").exists());
}
