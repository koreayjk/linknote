use std::net::IpAddr;
use std::process::Command;

pub fn validate_clipper_url(raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("https://") {
        let orig_rest = &trimmed[8..];
        (r, orig_rest)
    } else if let Some(r) = lower.strip_prefix("http://") {
        let orig_rest = &trimmed[7..];
        (r, orig_rest)
    } else {
        return Err("Only http:// and https:// URLs are allowed".to_string());
    };

    let authority = rest.0.split('/').next().unwrap_or("");
    let host_only = authority
        .split('@')
        .next_back()
        .unwrap_or("")
        .trim_start_matches('[');
    let host = if let Some(stripped) = host_only.strip_suffix(']') {
        stripped
    } else if host_only.contains(':') && !host_only.contains("::") {
        host_only.split(':').next().unwrap_or("")
    } else {
        host_only
    };

    if host.is_empty() {
        return Err("URL host is empty".to_string());
    }
    if host == "localhost" || host.ends_with(".localhost") || host.ends_with(".local") {
        return Err(format!("Localhost/private host blocked: {host}"));
    }

    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_private_or_loopback_ip(ip) {
            return Err(format!("Private/loopback IP blocked: {ip}"));
        }
    }

    Ok(trimmed.to_string())
}

fn is_private_or_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_multicast()
        }
        IpAddr::V6(v6) => {
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xfe00) == 0xfc00
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

pub fn fetch_url_html(raw_url: &str) -> Result<String, String> {
    let valid = validate_clipper_url(raw_url)?;
    let output = Command::new("/usr/bin/curl")
        .args([
            "-fsSL",
            "--max-time",
            "10",
            "--max-filesize",
            "2097152",
            "--proto",
            "=http,https",
            "--",
            &valid,
        ])
        .output()
        .map_err(|e| format!("Failed to invoke curl: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("URL fetch failed: {}", stderr.trim()));
    }

    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_ssrf_and_non_http_schemes() {
        assert!(validate_clipper_url("file:///etc/passwd").is_err());
        assert!(validate_clipper_url("http://localhost:8080/admin").is_err());
        assert!(validate_clipper_url("http://127.0.0.1/secret").is_err());
        assert!(validate_clipper_url("http://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_clipper_url("http://192.168.1.10/").is_err());
        assert!(validate_clipper_url("http://10.0.0.1/").is_err());
        assert!(validate_clipper_url("http://[::1]/").is_err());
        assert!(validate_clipper_url("https://example.org/sermon").is_ok());
    }
}
