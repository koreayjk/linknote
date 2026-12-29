use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    process::Command,
    time::{Duration, Instant},
};
use tauri::Url;

#[tauri::command]
pub async fn google_login(auth_url: String) -> Result<(String, String), String> {
    tauri::async_runtime::spawn_blocking(move || authorize(&auth_url))
        .await
        .map_err(|_| "Google 로그인 창을 열 수 없습니다.".to_string())?
}

fn authorize(auth_url: &str) -> Result<(String, String), String> {
    let mut url = Url::parse(auth_url).map_err(|_| "잘못된 인증 주소입니다.")?;
    if url.origin().ascii_serialization() != "https://accounts.google.com"
        || url.path() != "/o/oauth2/v2/auth"
        || url.query_pairs().any(|(k, _)| k == "redirect_uri")
    {
        return Err("잘못된 Google 로그인 주소입니다.".into());
    }
    let state = url
        .query_pairs()
        .find(|(k, _)| k == "state")
        .map(|(_, v)| v.into_owned())
        .ok_or("인증 요청을 확인할 수 없습니다.")?;
    let listener = TcpListener::bind("127.0.0.1:0").map_err(|e| e.to_string())?;
    listener.set_nonblocking(true).map_err(|e| e.to_string())?;
    let redirect = format!(
        "http://{}/",
        listener.local_addr().map_err(|e| e.to_string())?
    );
    url.query_pairs_mut().append_pair("redirect_uri", &redirect);
    #[cfg(target_os = "macos")]
    let mut browser = Command::new("open");
    #[cfg(target_os = "windows")]
    let mut browser = {
        let mut command = Command::new("rundll32.exe");
        command.arg("url.dll,FileProtocolHandler");
        command
    };
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    let mut browser = Command::new("xdg-open");
    let mut child = browser
        .arg(url.as_str())
        .spawn()
        .map_err(|e| e.to_string())?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(180) {
        let (mut stream, _) = match listener.accept() {
            Ok(pair) => pair,
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                std::thread::sleep(Duration::from_millis(100));
                continue;
            }
            Err(e) => return Err(e.to_string()),
        };
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .map_err(|e| e.to_string())?;
        let mut line = String::new();
        if BufReader::new((&stream).take(8192))
            .read_line(&mut line)
            .is_err()
        {
            continue;
        }
        let Some(query) = line.strip_prefix("GET /?").and_then(|s| s.split_once(' ')) else {
            continue;
        };
        let Ok(callback) = Url::parse(&format!("{}?{}", redirect, query.0)) else {
            continue;
        };
        if !callback
            .query_pairs()
            .any(|(key, value)| key == "state" && value == state)
        {
            continue;
        }
        let _ = stream.write_all("HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nConnection: close\r\n\r\nLinkNote 앱으로 돌아가세요.".as_bytes());
        return Ok((redirect, callback.query().unwrap_or_default().to_string()));
    }
    Err("Google 로그인 시간이 만료되었습니다.".into())
}
