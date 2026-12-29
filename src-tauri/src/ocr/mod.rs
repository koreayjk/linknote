pub mod macos_vision;
pub mod worker;

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use thiserror::Error;

#[derive(Debug, Error)]
pub enum OcrError {
    #[error("OCR IO error: {0}")]
    Io(#[from] std::io::Error),
    #[error("OCR provider failed: {0}")]
    Failed(String),
    #[error("OCR cancelled")]
    Cancelled,
    #[error("OCR timed out after {0:?}")]
    TimedOut(Duration),
}

pub trait OcrProvider: Send + Sync {
    fn provider_name(&self) -> &'static str;
    fn extract_text(&self, file_path: &Path) -> Result<String, OcrError>;

    fn extract_text_with_cancel(
        &self,
        file_path: &Path,
        cancel: &AtomicBool,
    ) -> Result<String, OcrError> {
        if cancel.load(Ordering::Acquire) {
            return Err(OcrError::Cancelled);
        }
        self.extract_text(file_path)
    }
}

pub struct NoopOcrProvider;

impl OcrProvider for NoopOcrProvider {
    fn provider_name(&self) -> &'static str {
        "noop"
    }

    fn extract_text(&self, _file_path: &Path) -> Result<String, OcrError> {
        Ok(String::new())
    }
}

pub fn default_ocr_provider(bin_dir: &Path) -> Arc<dyn OcrProvider> {
    #[cfg(target_os = "macos")]
    {
        Arc::new(macos_vision::AppleVisionOcr::new(bin_dir.to_path_buf()))
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = bin_dir;
        Arc::new(NoopOcrProvider)
    }
}
