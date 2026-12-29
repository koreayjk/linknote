//! OS secure credential storage (macOS Keychain / Windows Credential Manager)
//! for long-lived Sync Bearer tokens (Issue 06).

use keyring::Entry;

const KEYCHAIN_SERVICE: &str = "org.linknote.app.sync";

fn entry_for(account: &str) -> Result<Entry, String> {
    let trimmed = account.trim();
    if trimmed.is_empty() {
        return Err("credential account must not be empty".to_string());
    }
    Entry::new(KEYCHAIN_SERVICE, trimmed).map_err(|e| format!("keyring init error: {e}"))
}

pub fn store_auth_token(account: &str, token: &str) -> Result<(), String> {
    let entry = entry_for(account)?;
    let trimmed = token.trim();
    if trimmed.is_empty() {
        return delete_auth_token(account);
    }
    entry
        .set_password(trimmed)
        .map_err(|e| format!("failed to store credential in OS keychain: {e}"))
}

pub fn load_auth_token(account: &str) -> Result<Option<String>, String> {
    let entry = entry_for(account)?;
    match entry.get_password() {
        Ok(secret) => {
            let trimmed = secret.trim().to_string();
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed))
            }
        }
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(e) => Err(format!("failed to load credential from OS keychain: {e}")),
    }
}

pub fn delete_auth_token(account: &str) -> Result<(), String> {
    let entry = entry_for(account)?;
    match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(e) => Err(format!("failed to delete credential from OS keychain: {e}")),
    }
}
