//! HTTPS for the local network (same behaviour as apps/api/src/lib/tls.ts). Phones only allow the camera
//! on secure pages, so the server also listens on HTTPS with a self-signed certificate created on first
//! start and kept in `<data>/tls`. The browser shows a one-time warning the user accepts.
use std::path::Path;

pub fn load_or_create(data_dir: &Path) -> Result<(String, String), String> {
    let dir = data_dir.join("tls");
    let (cert_f, key_f, meta_f) = (dir.join("cert.pem"), dir.join("key.pem"), dir.join("expires"));
    if let (Ok(c), Ok(k), Ok(m)) = (std::fs::read_to_string(&cert_f), std::fs::read_to_string(&key_f), std::fs::read_to_string(&meta_f)) {
        let expires: i64 = m.trim().parse().unwrap_or(0);
        if expires > chrono::Utc::now().timestamp() + 7 * 86400 { return Ok((c, k)); }
    }
    let mut names = vec!["localhost".to_string()];
    for ifa in if_addrs::get_if_addrs().unwrap_or_default() {
        if let std::net::IpAddr::V4(ip) = ifa.ip() { names.push(ip.to_string()); }
    }
    let mut params = rcgen::CertificateParams::new(names).map_err(|e| e.to_string())?;
    params.distinguished_name.push(rcgen::DnType::CommonName, "Borregos Performance (red local)");
    let now = chrono::Utc::now();
    let ymd = |t: chrono::DateTime<chrono::Utc>| {
        let d = t.date_naive();
        use chrono::Datelike;
        rcgen::date_time_ymd(d.year(), d.month() as u8, d.day() as u8)
    };
    params.not_before = ymd(now - chrono::Duration::days(1));
    let until = now + chrono::Duration::days(730);
    params.not_after = ymd(until);
    let key = rcgen::KeyPair::generate().map_err(|e| e.to_string())?;
    let cert = params.self_signed(&key).map_err(|e| e.to_string())?;
    let (c, k) = (cert.pem(), key.serialize_pem());
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    std::fs::write(&cert_f, &c).map_err(|e| e.to_string())?;
    std::fs::write(&key_f, &k).map_err(|e| e.to_string())?;
    std::fs::write(&meta_f, until.timestamp().to_string()).map_err(|e| e.to_string())?;
    Ok((c, k))
}
