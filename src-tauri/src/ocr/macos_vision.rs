use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::{Duration, Instant};

use crate::ocr::{OcrError, OcrProvider};

const SWIFT_SOURCE: &str = include_str!("../../resources/linknote_ocr.swift");
const DEFAULT_SWIFTC_TIMEOUT: Duration = Duration::from_secs(60);
const DEFAULT_OCR_EXEC_TIMEOUT: Duration = Duration::from_secs(30);
const POLL_INTERVAL: Duration = Duration::from_millis(40);

pub struct AppleVisionOcr {
    bin_dir: PathBuf,
    compile_lock: Mutex<()>,
    exec_timeout: Duration,
}

impl AppleVisionOcr {
    pub fn new(bin_dir: PathBuf) -> Self {
        Self {
            bin_dir,
            compile_lock: Mutex::new(()),
            exec_timeout: DEFAULT_OCR_EXEC_TIMEOUT,
        }
    }

    pub fn with_timeout(bin_dir: PathBuf, exec_timeout: Duration) -> Self {
        Self {
            bin_dir,
            compile_lock: Mutex::new(()),
            exec_timeout,
        }
    }

    fn ensure_binary(&self, cancel: &AtomicBool) -> Result<PathBuf, OcrError> {
        if cancel.load(Ordering::Acquire) {
            return Err(OcrError::Cancelled);
        }
        let _guard = self
            .compile_lock
            .lock()
            .map_err(|_| OcrError::Failed("OCR compile lock poisoned".into()))?;
        if cancel.load(Ordering::Acquire) {
            return Err(OcrError::Cancelled);
        }

        fs::create_dir_all(&self.bin_dir)?;
        let src_path = self.bin_dir.join("linknote_ocr.swift");
        let bin_path = self.bin_dir.join("linknote_ocr");

        let needs_compile = !bin_path.exists()
            || fs::read_to_string(&src_path).ok().as_deref() != Some(SWIFT_SOURCE);

        if needs_compile {
            fs::write(&src_path, SWIFT_SOURCE)?;
            let mut cmd = Command::new("/usr/bin/swiftc");
            cmd.arg("-O").arg(&src_path).arg("-o").arg(&bin_path);
            let output =
                run_command_with_timeout_and_cancel(&mut cmd, DEFAULT_SWIFTC_TIMEOUT, cancel)?;
            if !output.status.success() {
                let stderr = String::from_utf8_lossy(&output.stderr);
                return Err(OcrError::Failed(format!(
                    "swiftc failed with exit status {}: {}",
                    output.status,
                    stderr.trim()
                )));
            }
        }

        Ok(bin_path)
    }
}

/// Issue 18 Fix: Spawns a child process with piped stdout/stderr reader threads,
/// enforces an upper execution timeout, and kills the subprocess immediately if
/// `cancel` is triggered (e.g. during Vault switch).
pub fn run_command_with_timeout_and_cancel(
    cmd: &mut Command,
    timeout: Duration,
    cancel: &AtomicBool,
) -> Result<Output, OcrError> {
    if cancel.load(Ordering::Acquire) {
        return Err(OcrError::Cancelled);
    }

    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn()?;
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_handle = thread::spawn(move || -> Vec<u8> {
        let mut buf = Vec::new();
        if let Some(mut out) = stdout_pipe {
            let _ = out.read_to_end(&mut buf);
        }
        buf
    });
    let stderr_handle = thread::spawn(move || -> Vec<u8> {
        let mut buf = Vec::new();
        if let Some(mut err) = stderr_pipe {
            let _ = err.read_to_end(&mut buf);
        }
        buf
    });

    let started = Instant::now();
    loop {
        if let Some(status) = child.try_wait()? {
            let stdout = stdout_handle.join().unwrap_or_default();
            let stderr = stderr_handle.join().unwrap_or_default();
            return Ok(Output {
                status,
                stdout,
                stderr,
            });
        }

        if cancel.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_handle.join();
            let _ = stderr_handle.join();
            return Err(OcrError::Cancelled);
        }

        if started.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_handle.join();
            let _ = stderr_handle.join();
            return Err(OcrError::TimedOut(timeout));
        }

        thread::sleep(POLL_INTERVAL);
    }
}

impl OcrProvider for AppleVisionOcr {
    fn provider_name(&self) -> &'static str {
        "apple-vision"
    }

    fn extract_text(&self, file_path: &Path) -> Result<String, OcrError> {
        let never_cancel = AtomicBool::new(false);
        self.extract_text_with_cancel(file_path, &never_cancel)
    }

    fn extract_text_with_cancel(
        &self,
        file_path: &Path,
        cancel: &AtomicBool,
    ) -> Result<String, OcrError> {
        let bin = self.ensure_binary(cancel)?;
        let mut cmd = Command::new(bin);
        cmd.arg(file_path);
        let output = run_command_with_timeout_and_cancel(&mut cmd, self.exec_timeout, cancel)?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(OcrError::Failed(stderr.trim().to_string()));
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    }
}
