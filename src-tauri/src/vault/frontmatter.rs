use icu_normalizer::ComposingNormalizerBorrowed;
use std::path::{Component, Path, PathBuf};

/// L-08 Fix: Standard UAX #15 Unicode NFC normalization via ICU4X (`icu_normalizer`),
/// handling Hangul Jamo composition, Latin combining marks, CJK compatibility, and all scripts.
pub fn normalize_nfc(input: &str) -> String {
    ComposingNormalizerBorrowed::new_nfc()
        .normalize(input)
        .into_owned()
}

#[derive(Debug)]
pub struct SplitContent<'a> {
    pub has_frontmatter: bool,
    pub frontmatter: Frontmatter,
    pub body: &'a str,
}

#[derive(Debug, Clone, Default)]
pub struct Frontmatter {
    lines: Vec<String>,
}

impl Frontmatter {
    pub fn split(content: &str) -> SplitContent<'_> {
        let after_open = if let Some(rest) = content.strip_prefix("---\n") {
            Some(rest)
        } else {
            content.strip_prefix("---\r\n")
        };

        let Some(after_open) = after_open else {
            return SplitContent {
                has_frontmatter: false,
                frontmatter: Frontmatter::default(),
                body: content,
            };
        };

        let mut offset = 0usize;
        for line in after_open.split_inclusive('\n') {
            let without_nl = line.strip_suffix('\n').unwrap_or(line);
            let without_cr = without_nl.strip_suffix('\r').unwrap_or(without_nl);
            if without_cr.trim_end() == "---" {
                let raw = &after_open[..offset];
                let lines = raw
                    .lines()
                    .map(|l| l.strip_suffix('\r').unwrap_or(l).to_string())
                    .collect();
                let body = &after_open[offset + line.len()..];
                return SplitContent {
                    has_frontmatter: true,
                    frontmatter: Frontmatter { lines },
                    body,
                };
            }
            offset += line.len();
        }

        SplitContent {
            has_frontmatter: false,
            frontmatter: Frontmatter::default(),
            body: content,
        }
    }

    pub fn lines(&self) -> &[String] {
        &self.lines
    }

    pub fn get(&self, key: &str) -> Option<String> {
        for line in &self.lines {
            if let Some((raw_key, raw_value)) = split_key_value(line) {
                if raw_key == key {
                    return Some(unquote(raw_value.trim()));
                }
            }
        }
        None
    }

    pub fn set(&mut self, key: &str, value: &str) {
        let rendered = format!("{key}: {value}");
        for line in &mut self.lines {
            if let Some((raw_key, _)) = split_key_value(line) {
                if raw_key == key {
                    *line = rendered;
                    return;
                }
            }
        }
        self.lines.push(rendered);
    }

    /// Merge keys from `other` into `self`, preserving all existing keys/comments
    /// in `self` that are not explicitly present in `other`.
    pub fn merge_from(&mut self, other: &Frontmatter) {
        for other_line in &other.lines {
            if let Some((other_key, _)) = split_key_value(other_line) {
                let mut replaced = false;
                for self_line in &mut self.lines {
                    if let Some((self_key, _)) = split_key_value(self_line) {
                        if self_key == other_key {
                            *self_line = other_line.clone();
                            replaced = true;
                            break;
                        }
                    }
                }
                if !replaced {
                    self.lines.push(other_line.clone());
                }
            }
        }
    }

    pub fn linknote_id(&self) -> Option<String> {
        let raw = self.get("linknote_id")?;
        let trimmed = raw.trim();
        if let Ok(id) = uuid::Uuid::parse_str(trimmed) {
            return Some(id.to_string());
        }
        // H-06 Fix: Also preserve valid cross-device sync IDs (e.g. `note-<uuid>` from web clients)
        if !trimmed.is_empty()
            && trimmed.len() <= 128
            && !trimmed.starts_with("path:")
            && trimmed
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        {
            return Some(trimmed.to_string());
        }
        None
    }

    pub fn set_linknote_id(&mut self, id: &str) {
        self.set("linknote_id", &format!("\"{id}\""));
    }

    pub fn remove(&mut self, key: &str) {
        self.lines.retain(|line| {
            split_key_value(line)
                .map(|(k, _)| k != key)
                .unwrap_or(true)
        });
    }

    pub fn parse_tags(&self) -> Vec<String> {
        let Some(raw) = self.get("tags") else {
            return Vec::new();
        };
        let trimmed = raw.trim();
        let inner = trimmed
            .strip_prefix('[')
            .and_then(|s| s.strip_suffix(']'))
            .unwrap_or(trimmed);
        inner
            .split(',')
            .map(|part| unquote(part.trim()))
            .map(|s| normalize_nfc(s.trim()))
            .filter(|s| !s.is_empty())
            .collect()
    }

    pub fn set_tags(&mut self, tags: &[String]) {
        if tags.is_empty() {
            self.remove("tags");
            return;
        }
        let rendered = tags
            .iter()
            .map(|t| format!("\"{}\"", t.trim().replace('"', "\\\"")))
            .collect::<Vec<_>>()
            .join(", ");
        self.set("tags", &format!("[{rendered}]"));
    }

    pub fn metadata_props(&self) -> (String, Option<String>, Option<String>, Vec<String>) {
        let status = self
            .get("status")
            .map(|s| normalize_nfc(s.trim()))
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "대기".to_string());
        let due_date = self
            .get("due_date")
            .or_else(|| self.get("date"))
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let assignee = self
            .get("assignee")
            .map(|s| normalize_nfc(s.trim()))
            .filter(|s| !s.is_empty());
        let tags = self.parse_tags();
        (status, due_date, assignee, tags)
    }

    pub fn render(&self, body: &str) -> String {
        let mut out = String::from("---\n");
        for line in &self.lines {
            out.push_str(line);
            out.push('\n');
        }
        out.push_str("---\n");
        out.push_str(body);
        out
    }
}

fn split_key_value(line: &str) -> Option<(&str, &str)> {
    let trimmed = line.trim_start();
    if trimmed.starts_with('#') || trimmed.is_empty() {
        return None;
    }
    let idx = trimmed.find(':')?;
    Some((trimmed[..idx].trim(), &trimmed[idx + 1..]))
}

fn unquote(value: &str) -> String {
    let bytes = value.as_bytes();
    if bytes.len() >= 2 {
        let first = bytes[0];
        let last = bytes[bytes.len() - 1];
        if (first == b'"' && last == b'"') || (first == b'\'' && last == b'\'') {
            return value[1..value.len() - 1].to_string();
        }
    }
    value.to_string()
}

/// Resolve a vault-relative (or absolute) path, ensuring the final target and
/// every existing ancestor stay within the canonical vault root. Parent-dir
/// traversal and symlink escapes are rejected.
pub fn resolve_safe_path(root: &Path, input: &str) -> Result<PathBuf, crate::vault::VaultError> {
    use crate::vault::VaultError;

    if input.trim().is_empty() || input.contains('\0') {
        return Err(VaultError::InvalidPath(format!(
            "invalid note path: {input:?}"
        )));
    }

    let raw = Path::new(input);
    if raw
        .components()
        .any(|c| matches!(c, Component::ParentDir))
    {
        return Err(VaultError::PathEscape(format!(
            "path traversal is not allowed: {input}"
        )));
    }

    let cleaned = if raw.is_absolute() {
        normalize_lexical(raw)?
    } else {
        normalize_lexical(&root.join(raw))?
    };

    let root = std::fs::canonicalize(root)?;
    let resolved = canonicalize_existing_ancestor(&cleaned)?;
    if !resolved.starts_with(&root) {
        return Err(VaultError::PathEscape(format!(
            "path escapes vault root: {input}"
        )));
    }
    if resolved == root {
        return Err(VaultError::InvalidPath(format!(
            "path points at vault root: {input}"
        )));
    }
    Ok(resolved)
}

fn normalize_lexical(path: &Path) -> Result<PathBuf, crate::vault::VaultError> {
    use crate::vault::VaultError;
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::ParentDir => {
                return Err(VaultError::PathEscape(format!(
                    "path traversal is not allowed: {}",
                    path.display()
                )))
            }
            Component::CurDir => {}
            Component::RootDir => out.push(std::path::MAIN_SEPARATOR.to_string()),
            Component::Prefix(prefix) => out.push(prefix.as_os_str()),
            Component::Normal(seg) => out.push(seg),
        }
    }
    Ok(out)
}

fn canonicalize_existing_ancestor(candidate: &Path) -> Result<PathBuf, crate::vault::VaultError> {
    use crate::vault::VaultError;
    let mut probe = candidate.to_path_buf();
    let mut tail: Vec<std::ffi::OsString> = Vec::new();

    loop {
        match std::fs::canonicalize(&probe) {
            Ok(canon) => {
                let mut resolved = canon;
                for part in tail.iter().rev() {
                    resolved.push(part);
                }
                return Ok(resolved);
            }
            Err(err)
                if err.kind() == std::io::ErrorKind::NotFound
                    || err.kind() == std::io::ErrorKind::NotADirectory =>
            {
                if std::fs::symlink_metadata(&probe)
                    .map(|m| m.file_type().is_symlink())
                    .unwrap_or(false)
                {
                    return Err(VaultError::PathEscape(format!(
                        "symlink cannot be resolved safely: {}",
                        probe.display()
                    )));
                }
                let Some(name) = probe.file_name().map(|n| n.to_os_string()) else {
                    return Err(VaultError::InvalidPath(format!(
                        "invalid path: {}",
                        candidate.display()
                    )));
                };
                tail.push(name);
                let Some(parent) = probe.parent() else {
                    return Err(VaultError::InvalidPath(format!(
                        "invalid path: {}",
                        candidate.display()
                    )));
                };
                probe = parent.to_path_buf();
            }
            Err(err) => return Err(VaultError::Io(err)),
        }
    }
}

pub fn relative_path(root: &Path, path: &Path) -> String {
    let rel = path.strip_prefix(root).unwrap_or(path);
    rel.components()
        .filter_map(|c| match c {
            Component::Normal(seg) => Some(seg.to_string_lossy().to_string()),
            _ => None,
        })
        .collect::<Vec<_>>()
        .join("/")
}

pub fn collect_markdown_files(root: &Path) -> Result<Vec<PathBuf>, crate::vault::VaultError> {
    let mut files = Vec::new();
    let mut stack = vec![root.to_path_buf()];

    while let Some(dir) = stack.pop() {
        for entry in std::fs::read_dir(&dir)? {
            let entry = entry?;
            let file_type = entry.file_type()?;
            let name = entry.file_name().to_string_lossy().to_string();
            let path = entry.path();

            if file_type.is_symlink() {
                continue;
            }
            if file_type.is_dir() {
                if name.starts_with('.') {
                    continue;
                }
                stack.push(path);
            } else if file_type.is_file()
                && !name.starts_with('.')
                && name.to_lowercase().ends_with(".md")
            {
                files.push(path);
            }
        }
    }

    files.sort();
    Ok(files)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalizes_decomposed_hangul() {
        let nfd = "\u{1100}\u{1175}\u{1103}\u{1169}"; // 기 + 도
        assert_eq!(normalize_nfc(nfd), "기도");
        assert_eq!(normalize_nfc("\u{1100}\u{1169}"), "고");
        assert_eq!(normalize_nfc("기도제목"), "기도제목");
        // L-08: Also normalizes non-Hangul combining sequences (e.g. Latin Cafe\u{0301} -> Café)
        assert_eq!(normalize_nfc("Cafe\u{0301}"), "Café");
    }

    #[test]
    fn preserves_unknown_frontmatter_lines() {
        let raw = "---\nlinknote_id: \"11111111-1111-4111-8111-111111111111\"\ncustom: keep me\n---\n# Title\nBody\n";
        let split = Frontmatter::split(raw);
        assert!(split.has_frontmatter);
        assert_eq!(
            split.frontmatter.linknote_id().as_deref(),
            Some("11111111-1111-4111-8111-111111111111")
        );
        assert_eq!(split.frontmatter.get("custom").as_deref(), Some("keep me"));
        assert_eq!(split.body, "# Title\nBody\n");
    }
}
