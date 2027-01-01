//! Videos on this Mac or Linux computer. The page cannot be handed a file there, as it can on Windows, and Linux's
//! player only reads addresses. So each file gets an address that only this computer can reach and nobody can guess.
use crate::Ask;
use std::{
    fs,
    io::{self, Read, Seek, SeekFrom, Write},
    net::{Ipv4Addr, TcpListener, TcpStream},
    os::unix::{
        ffi::{OsStrExt, OsStringExt},
        net::{UnixListener, UnixStream},
    },
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    thread,
    time::Duration,
};
use tao::event_loop::EventLoopProxy;

static SHARED: Mutex<Vec<(String, PathBuf)>> = Mutex::new(Vec::new());
static PORT: OnceLock<u16> = OnceLock::new();

fn door(folder: &Path) -> PathBuf {
    folder.join("open.sock")
}

/// Waits for files from copies started later: only one CastLink stays open.
pub fn listen(folder: &Path, asks: EventLoopProxy<Ask>) {
    let _ = fs::remove_file(door(folder));      // left by the last one
    let Ok(listener) = UnixListener::bind(door(folder)) else { return };
    thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut list = Vec::new();
            let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
            if (&mut stream).take(1 << 20).read_to_end(&mut list).is_ok() {
                let files = list.split(|b| *b == 0).filter(|f| !f.is_empty()).map(|f| std::ffi::OsString::from_vec(f.to_vec()).into()).collect();
                let _ = asks.send_event(Ask::Open(files));
            }
        }
    });
}

/// Gives the files to the CastLink that is already open.
pub fn hand_over(folder: &Path, files: &[PathBuf]) {
    for _ in 0..50 {
        if let Ok(mut stream) = UnixStream::connect(door(folder)) {
            let _ = stream.write_all(&files.iter().map(|f| f.as_os_str().as_bytes()).collect::<Vec<_>>().join(&0));
            return;
        }
        thread::sleep(Duration::from_millis(100));       // it may have been started a moment ago
    }
}

/// Tells the page where each file is and what it is called.
pub fn give(view: &wry::WebView, files: &[PathBuf]) -> io::Result<()> {
    let mut list = Vec::new();
    for file in files {
        let name = file.file_name().unwrap_or_default().to_string_lossy();
        list.push(format!("[{},{}]", quote(&share(file)?), quote(&name)));
    }
    view.evaluate_script(&format!("window.castlinkFiles&&castlinkFiles([{}])", list.join(","))).map_err(io::Error::other)
}

fn quote(text: &str) -> String {
    let mut out = String::from("\"");
    for c in text.encode_utf16() {
        match char::from_u32(c.into()) {
            Some(c) if c.is_ascii_alphanumeric() || " .-_:/".contains(c) => out.push(c),
            _ => out += &format!("\\u{c:04x}"),
        }
    }
    out + "\""
}

fn share(file: &Path) -> io::Result<String> {
    let port = match PORT.get() {
        Some(port) => *port,
        None => {
            let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
            let port = listener.local_addr()?.port();
            thread::spawn(move || {
                for stream in listener.incoming().flatten() {
                    thread::spawn(move || drop(serve(stream)));
                }
            });
            *PORT.get_or_init(|| port)
        }
    };
    let mut random = [0; 16];
    fs::File::open("/dev/urandom")?.read_exact(&mut random)?;
    let code: String = random.iter().map(|b| format!("{b:02x}")).collect();
    let path = format!("/castlink/{code}");
    SHARED.lock().unwrap().push((path.clone(), file.to_path_buf()));
    Ok(format!("http://127.0.0.1:{port}{path}"))
}

fn kind(file: &Path) -> &'static str {
    match file.extension().unwrap_or_default().to_string_lossy().to_ascii_lowercase().as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "ts" | "mts" | "m2ts" => "video/mp2t",
        "mpg" | "mpeg" => "video/mpeg",
        "ogv" => "video/ogg",
        "avi" => "video/x-msvideo",
        _ => "application/octet-stream",
    }
}

/// The part asked for, as first and last byte. None is the whole file.
fn range(asked: &str, size: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some((from, to)) = asked.trim().strip_prefix("bytes=").and_then(|r| r.split_once('-')) else { return Ok(None) };
    let last = size.checked_sub(1).ok_or(())?;
    let (from, to) = match (from.trim().parse::<u64>(), to.trim().parse::<u64>()) {
        (Ok(from), Ok(to)) => (from, to.min(last)),
        (Ok(from), _) => (from, last),
        (_, Ok(end)) if end > 0 => (size.saturating_sub(end), last),
        _ => return Ok(None),
    };
    if from > to { Err(()) } else { Ok(Some((from, to))) }
}

fn serve(mut stream: TcpStream) -> io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(10)))?;
    let (mut head, mut part) = (Vec::new(), [0; 2048]);
    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
        let got = stream.read(&mut part)?;
        if got == 0 || head.len() > 32768 {
            return Ok(());
        }
        head.extend_from_slice(&part[..got]);
    }
    let head = String::from_utf8_lossy(&head);
    let mut first = head.split_whitespace();
    let (method, path) = (first.next().unwrap_or(""), first.next().unwrap_or(""));
    let file = SHARED.lock().unwrap().iter().find(|(p, _)| p == path).map(|(_, f)| f.clone());
    let open = file.filter(|_| method == "GET" || method == "HEAD").and_then(|f| Some((fs::File::open(&f).ok()?, f)));
    let Some((mut file, name)) = open else {
        return stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    };
    let size = file.metadata()?.len();
    let asked = head.lines().find_map(|l| l.split_once(':').filter(|(k, _)| k.eq_ignore_ascii_case("range")).map(|(_, v)| v)).unwrap_or("");
    let Ok(piece) = range(asked, size) else {
        return stream.write_all(format!("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{size}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").as_bytes());
    };
    let (from, length) = piece.map_or((0, size), |(from, to)| (from, to - from + 1));
    let status = match piece {
        Some((from, to)) => format!("206 Partial Content\r\nContent-Range: bytes {from}-{to}/{size}"),
        None => "200 OK".into(),
    };
    let kind = kind(&name);
    stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {length}\r\nAccept-Ranges: bytes\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n").as_bytes())?;
    if method == "GET" {
        file.seek(SeekFrom::Start(from))?;
        io::copy(&mut file.take(length), &mut stream)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parts() {
        assert_eq!(range("", 100), Ok(None));
        assert_eq!(range("bytes=0-", 100), Ok(Some((0, 99))));
        assert_eq!(range(" bytes=10-19", 100), Ok(Some((10, 19))));
        assert_eq!(range("bytes=90-500", 100), Ok(Some((90, 99))));
        assert_eq!(range("bytes=-10", 100), Ok(Some((90, 99))));
        assert_eq!(range("bytes=100-", 100), Err(()));
        assert_eq!(range("bytes=0-", 0), Err(()));
    }
    #[test]
    fn quotes() {
        assert_eq!(quote("a\"b</\u{1F600}"), "\"a\\u0022b\\u003c/\\ud83d\\ude00\"");
    }
}
