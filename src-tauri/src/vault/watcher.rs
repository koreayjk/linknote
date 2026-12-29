use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::thread;
use std::time::{Duration, Instant};

use notify::{Config, Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::vault::frontmatter::relative_path;

pub struct VaultWatcher {
    stop_tx: Option<mpsc::Sender<()>>,
    _watcher: RecommendedWatcher,
}

impl VaultWatcher {
    /// Issue 13 Fix: Collects changed relative vault paths across the debounce
    /// window and delivers only the affected paths to `on_change`.
    pub fn start<F>(root: &Path, on_change: F) -> Result<Self, notify::Error>
    where
        F: Fn(Vec<String>) + Send + 'static,
    {
        let root_buf: PathBuf = root.to_path_buf();
        let (event_tx, event_rx) = mpsc::channel::<Vec<String>>();
        let (stop_tx, stop_rx) = mpsc::channel::<()>();

        let root_for_cb = root_buf.clone();
        let mut watcher = RecommendedWatcher::new(
            move |res: Result<Event, notify::Error>| {
                let Ok(event) = res else { return };
                match event.kind {
                    EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_) => {
                        let mut rels = Vec::new();
                        for p in &event.paths {
                            if !is_relevant_vault_path(p) {
                                continue;
                            }
                            let rel = relative_path(&root_for_cb, p);
                            if !rel.is_empty() && !rel.starts_with("..") {
                                rels.push(rel);
                            }
                        }
                        if !rels.is_empty() {
                            let _ = event_tx.send(rels);
                        }
                    }
                    _ => {}
                }
            },
            Config::default(),
        )?;

        watcher.watch(root, RecursiveMode::Recursive)?;

        thread::spawn(move || {
            let mut window: Option<(Instant, Instant)> = None;
            let mut pending_paths: HashSet<String> = HashSet::new();

            loop {
                if stop_rx.try_recv().is_ok() {
                    break;
                }

                let wait = window.map_or(Duration::from_millis(60), |(first, last)| {
                    remaining(first, last, Instant::now()).min(Duration::from_millis(60))
                });
                match event_rx.recv_timeout(wait) {
                    Ok(paths) => {
                        pending_paths.extend(paths);
                        let now = Instant::now();
                        window.get_or_insert((now, now)).1 = now;
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => break,
                }
                if let Some((first, last)) = window {
                    if remaining(first, last, Instant::now()).is_zero() {
                        window = None;
                        let mut batch: Vec<String> = pending_paths.drain().collect();
                        batch.sort();
                        if !batch.is_empty() {
                            on_change(batch);
                        }
                    }
                }
            }
        });

        Ok(Self {
            stop_tx: Some(stop_tx),
            _watcher: watcher,
        })
    }
}

impl Drop for VaultWatcher {
    fn drop(&mut self) {
        if let Some(tx) = self.stop_tx.take() {
            let _ = tx.send(());
        }
    }
}

fn is_relevant_vault_path(path: &Path) -> bool {
    for comp in path.components() {
        let name = comp.as_os_str().to_string_lossy();
        if name.starts_with('.') && name != "." {
            return false;
        }
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());
    matches!(
        ext.as_deref(),
        Some("md") | Some("png") | Some("jpg") | Some("jpeg") | Some("webp") | Some("pdf")
    ) || path.is_dir()
}

fn remaining(first: Instant, last: Instant, now: Instant) -> Duration {
    let deadline = (first + Duration::from_secs(1)).min(last + Duration::from_millis(160));
    deadline.saturating_duration_since(now)
}

#[test]
fn debounce_limits_continuous_events_and_coalesces_bursts() {
    let first = Instant::now();
    let last = first + Duration::from_millis(950);
    assert_eq!(remaining(first, first, first), Duration::from_millis(160));
    assert_eq!(remaining(first, last, last), Duration::from_millis(50));
    assert!(remaining(first, last, first + Duration::from_secs(1)).is_zero());
}
