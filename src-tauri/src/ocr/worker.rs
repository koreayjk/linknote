use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, SyncSender, TrySendError};
use std::sync::Arc;
use std::thread;

use rusqlite::params;

use crate::db;
use crate::ocr::{OcrError, OcrProvider};
use crate::vault::frontmatter::normalize_nfc;

pub const DEFAULT_OCR_QUEUE_CAPACITY: usize = 32;

pub struct OcrJob {
    pub attachment_id: String,
    pub note_id: Option<String>,
    pub abs_path: PathBuf,
    pub db_path: PathBuf,
    pub provider: Arc<dyn OcrProvider>,
}

/// Issue 18 Fix: Bounded background queue (`sync_channel`) with explicit atomic
/// cancellation so large PDF queues cannot grow without bound and Vault switches
/// abort in-flight/queued OCR work cleanly outside the Vault Mutex.
pub struct OcrWorker {
    tx: Option<SyncSender<OcrJob>>,
    cancelled: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl OcrWorker {
    pub fn start() -> Self {
        Self::start_with_capacity(DEFAULT_OCR_QUEUE_CAPACITY)
    }

    pub fn start_with_capacity(capacity: usize) -> Self {
        let cap = capacity.max(1);
        let (tx, rx) = mpsc::sync_channel::<OcrJob>(cap);
        let cancelled = Arc::new(AtomicBool::new(false));
        let worker_cancel = Arc::clone(&cancelled);

        let handle = thread::spawn(move || {
            while let Ok(job) = rx.recv() {
                if worker_cancel.load(Ordering::Acquire) {
                    mark_job_failed(&job);
                    break;
                }
                process_job(&job, &worker_cancel);
                if worker_cancel.load(Ordering::Acquire) {
                    break;
                }
            }
            // Drain any remaining queued items cleanly as failed/aborted on cancellation
            while let Ok(rem) = rx.try_recv() {
                mark_job_failed(&rem);
            }
        });

        Self {
            tx: Some(tx),
            cancelled,
            handle: Some(handle),
        }
    }

    /// Non-blocking bounded enqueue. Returns `true` if queued, `false` if queue
    /// is full or worker is shutting down (marking the attachment `failed`).
    pub fn enqueue(&self, job: OcrJob) -> bool {
        if self.cancelled.load(Ordering::Acquire) {
            mark_job_failed(&job);
            return false;
        }
        let Some(tx) = &self.tx else {
            mark_job_failed(&job);
            return false;
        };
        match tx.try_send(job) {
            Ok(()) => true,
            Err(TrySendError::Full(rejected)) | Err(TrySendError::Disconnected(rejected)) => {
                mark_job_failed(&rejected);
                false
            }
        }
    }

    pub fn cancel(&self) {
        self.cancelled.store(true, Ordering::Release);
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::Acquire)
    }

    pub fn shutdown(&mut self) {
        self.cancel();
        self.tx.take();
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for OcrWorker {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn mark_job_failed(job: &OcrJob) {
    let Some(db_str) = job.db_path.to_str() else {
        return;
    };
    if let Ok(conn) = db::init_index_db(db_str) {
        let _ = conn.execute(
            "UPDATE attachments SET ocr_status = 'failed' WHERE id = ?1 AND ocr_status IN ('pending', 'processing')",
            params![job.attachment_id],
        );
    }
}

fn process_job(job: &OcrJob, cancel: &AtomicBool) {
    if cancel.load(Ordering::Acquire) {
        mark_job_failed(job);
        return;
    }
    let Some(db_str) = job.db_path.to_str() else {
        return;
    };
    let Ok(mut conn) = db::init_index_db(db_str) else {
        return;
    };

    let _ = conn.execute(
        "UPDATE attachments SET ocr_status = 'processing' WHERE id = ?1",
        params![job.attachment_id],
    );

    match job.provider.extract_text_with_cancel(&job.abs_path, cancel) {
        Ok(text) => {
            if cancel.load(Ordering::Acquire) {
                let _ = conn.execute(
                    "UPDATE attachments SET ocr_status = 'failed' WHERE id = ?1",
                    params![job.attachment_id],
                );
                return;
            }
            let clean = normalize_nfc(text.trim());
            let _ = conn.execute(
                "UPDATE attachments SET ocr_status = 'done', ocr_text = ?1 WHERE id = ?2",
                params![clean, job.attachment_id],
            );
            if let Some(note_id) = &job.note_id {
                let _ = db::refresh_note_ocr_fts(&mut conn, note_id);
            }
        }
        Err(OcrError::Cancelled) | Err(_) => {
            let _ = conn.execute(
                "UPDATE attachments SET ocr_status = 'failed' WHERE id = ?1",
                params![job.attachment_id],
            );
        }
    }
}
