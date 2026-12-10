//! «Visión en vivo» on the server (same behaviour as the Node server's lib/livevision.ts): which matches have it on
//! (organiser's choice, in memory like the live stream), the vision session of the recording that camera is making,
//! and the relay of its events to every device of the match over the match's WebSocket ({ type: "vision", ... }).
//!
//! - A camera starts recording a match with live vision on → the vision service starts a session on that recording
//!   (one camera at a time: the first recording; the others record as always).
//! - The recording ends (finalize) → the session takes the rest of the file *before* the server remuxes it.
//! - While a session runs, its events are polled from the service (127.0.0.1 only) and broadcast.

use super::St;
use axum::http::Method;
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex, time::Duration};

const POLL: Duration = Duration::from_millis(400);

struct Running { video_id: String, seq: i64, status: Value, done: bool }

#[derive(Default)]
pub struct LiveVision {
    armed: Mutex<HashMap<String, Option<String>>>,
    sessions: Mutex<HashMap<String, Running>>,
    by_video: Mutex<HashMap<String, String>>,
    errors: Mutex<HashMap<String, String>>,
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> { m.lock().unwrap_or_else(|e| e.into_inner()) }

impl LiveVision {
    pub fn state(&self, mid: &str) -> Value {
        let armed = lock(&self.armed).get(mid).cloned();
        let (video, status) = lock(&self.sessions).get(mid).map(|r| (Value::from(r.video_id.clone()), r.status.clone())).unwrap_or((Value::Null, Value::Null));
        json!({ "armed": armed.is_some(), "cameraProfileId": armed.flatten(), "videoId": video, "status": status,
                "error": lock(&self.errors).get(mid).cloned() })
    }

    fn announce(s: &St, mid: &str) { s.hub.send_public(mid, &json!({ "type": "vision", "state": s.live_vision.state(mid) })); }

    /// On / off for a match. On starts the vision module now, so the models load before the first recording.
    pub async fn arm(s: &St, mid: &str, on: bool, camera: Option<String>) -> Value {
        let lv = &s.live_vision;
        lock(&lv.errors).remove(mid);
        if on {
            lock(&lv.armed).insert(mid.into(), camera);
            // The models load now (in the background), not when the camera starts recording.
            match s.vision.ensure().await {
                Err(e) => { lock(&lv.errors).insert(mid.into(), e.message.to_string()); }
                Ok(_) => { if let Err(e) = s.vision.call(Method::POST, "/live/warm", None).await { lock(&lv.errors).insert(mid.into(), e); } }
            }
        } else {
            lock(&lv.armed).remove(mid);
            let running = lock(&lv.sessions).get(mid).filter(|r| !r.done).map(|r| r.video_id.clone());
            if let Some(vid) = running { Self::end_video(s, &vid).await; }
        }
        Self::announce(s, mid);
        lv.state(mid)
    }

    /// A camera started recording this match.
    pub async fn recording_started(s: St, mid: String, vid: String) {
        let lv = &s.live_vision;
        let Some(camera) = lock(&lv.armed).get(&mid).cloned() else { return };
        if lock(&lv.sessions).get(&mid).map_or(false, |r| !r.done) { return; }  // one camera at a time
        let started = match s.vision.ensure().await {
            Err(e) => Err(e.message.to_string()),
            Ok(_) => s.vision.call(Method::POST, "/live/sessions", Some(&json!({ "videoId": vid, "matchId": mid, "cameraProfileId": camera }))).await,
        };
        match started {
            Ok(j) => {
                lock(&lv.sessions).insert(mid.clone(), Running { video_id: vid.clone(), seq: 0, status: j["session"].clone(), done: false });
                lock(&lv.by_video).insert(vid.clone(), mid.clone());
                lock(&lv.errors).remove(&mid);
                tokio::spawn(Self::poll(s.clone(), mid.clone(), vid));
            }
            Err(e) => {
                crate::monitor::global().warn("vision", &format!("visión en vivo: {e}"));
                lock(&lv.errors).insert(mid.clone(), format!("Visión en vivo: {e}"));
            }
        }
        Self::announce(&s, &mid);
    }

    /// The recording ended: the session reads the rest of the file now (before the remux) and finishes what it has.
    pub async fn recording_ended(s: &St, vid: &str) {
        if !lock(&s.live_vision.by_video).contains_key(vid) { return; }
        Self::end_video(s, vid).await;
    }

    async fn end_video(s: &St, vid: &str) {
        if let Err(e) = s.vision.call(Method::POST, &format!("/live/sessions/{vid}/end"), None).await {
            crate::monitor::global().warn("vision", &format!("visión en vivo (fin): {e}"));
        }
    }

    async fn poll(s: St, mid: String, vid: String) {
        loop {
            tokio::time::sleep(POLL).await;
            let seq = match lock(&s.live_vision.sessions).get(&mid) { Some(r) if r.video_id == vid && !r.done => r.seq, _ => return };
            match s.vision.call(Method::GET, &format!("/live/sessions/{vid}?after={seq}"), None).await {
                Ok(j) => {
                    let events = j["events"].as_array().cloned().unwrap_or_default();
                    let state = j["status"]["state"].as_str().unwrap_or("").to_string();
                    {
                        let mut g = lock(&s.live_vision.sessions);
                        if let Some(r) = g.get_mut(&mid) {
                            if !j["status"].is_null() { r.status = j["status"].clone(); }
                            if let Some(last) = events.last().and_then(|e| e["seq"].as_i64()) { r.seq = last; }
                            if (state == "ended" || state == "error") && events.is_empty() { r.done = true; }
                        }
                    }
                    if !events.is_empty() {
                        s.hub.send_public(&mid, &json!({ "type": "vision", "videoId": vid, "events": events, "state": s.live_vision.state(&mid) }));
                    } else if state == "ended" || state == "error" {
                        Self::announce(&s, &mid);
                        return;
                    }
                }
                Err(_) => {
                    if s.vision.running_port().await.is_none() {
                        if let Some(r) = lock(&s.live_vision.sessions).get_mut(&mid) { r.done = true; }
                        lock(&s.live_vision.errors).insert(mid.clone(), "El módulo de visión se detuvo.".into());
                        Self::announce(&s, &mid);
                        return;
                    }
                }
            }
        }
    }

    /// Everything the session found so far (for a device that joins late or missed events).
    pub async fn snapshot(s: &St, mid: &str) -> Value {
        let vid = lock(&s.live_vision.sessions).get(mid).map(|r| r.video_id.clone());
        let chain = match vid {
            Some(v) => s.vision.call(Method::GET, &format!("/live/sessions/{v}/chain"), None).await.ok().map(|j| j["chain"].clone()).unwrap_or(Value::Null),
            None => Value::Null,
        };
        json!({ "state": s.live_vision.state(mid), "chain": chain })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn state_starts_off_and_says_what_is_armed() {
        let lv = LiveVision::default();
        assert_eq!(lv.state("m"), json!({ "armed": false, "cameraProfileId": null, "videoId": null, "status": null, "error": null }));
        lock(&lv.armed).insert("m".into(), Some("cam-1".into()));
        lock(&lv.sessions).insert("m".into(), Running { video_id: "v1".into(), seq: 3, status: json!({ "state": "running" }), done: false });
        assert_eq!(lv.state("m"), json!({ "armed": true, "cameraProfileId": "cam-1", "videoId": "v1", "status": { "state": "running" }, "error": null }));
    }
}
