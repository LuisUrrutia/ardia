use ardia_sync_relay::auth::{canonical_signing_input, now_ms, sha256_hex};
use ardia_sync_relay::config::RelayConfig;
use ardia_sync_relay::hub::ServerFrame;
use ardia_sync_relay::{bind_and_serve, build_state};
use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use ed25519_dalek::{Signer, SigningKey};
use futures::StreamExt;
use reqwest::{Client, Method, StatusCode};
use serde_json::{Value, json};
use std::time::{Duration, Instant};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;

struct TestDevice {
    id: String,
    key: SigningKey,
}

impl TestDevice {
    fn new(id: &str, seed: u8) -> Self {
        let mut bytes = [0u8; 32];
        bytes[0] = seed;
        bytes[31] = seed.wrapping_mul(17).wrapping_add(3);
        TestDevice {
            id: id.to_owned(),
            key: SigningKey::from_bytes(&bytes),
        }
    }

    fn pub_b64(&self) -> String {
        URL_SAFE_NO_PAD.encode(self.key.verifying_key().to_bytes())
    }

    fn sign(&self, method: &str, path: &str, ts: i64, body: &[u8]) -> String {
        let msg = canonical_signing_input(method, path, ts, &sha256_hex(body));
        URL_SAFE_NO_PAD.encode(self.key.sign(msg.as_bytes()).to_bytes())
    }

    #[allow(clippy::too_many_arguments)]
    async fn send(
        &self,
        client: &Client,
        base: &str,
        method: Method,
        path: &str,
        query: &str,
        body: Vec<u8>,
        extra: &[(&str, &str)],
    ) -> reqwest::Response {
        let ts = now_ms();
        let sig = self.sign(method.as_str(), path, ts, &body);
        let url = if query.is_empty() {
            format!("{base}{path}")
        } else {
            format!("{base}{path}?{query}")
        };
        let mut req = client
            .request(method, url)
            .header("x-ardia-device", &self.id)
            .header("x-ardia-timestamp", ts.to_string())
            .header("x-ardia-signature", sig);
        for (k, v) in extra {
            req = req.header(*k, *v);
        }
        req.body(body).send().await.unwrap()
    }
}

async fn start_test_relay(mut config: RelayConfig) -> (String, ardia_sync_relay::http::AppState) {
    config.port = 0;
    let state = build_state(config).await.unwrap();
    let (addr, _handle) = bind_and_serve(state.clone()).await.unwrap();
    (format!("http://{addr}"), state)
}

#[tokio::test]
async fn instant_ws_fanout_dedupe_seq_reused_compaction_and_revocation() {
    let (base, state) =
        start_test_relay(RelayConfig::for_tests("http://127.0.0.1:4321".to_owned())).await;
    let client = Client::new();

    let health = client.get(format!("{base}/healthz")).send().await.unwrap();
    assert_eq!(health.status(), StatusCode::OK);

    let chain = "aaaaaaaaaaaaaaaaaaaaaaaaaa";
    let scope = "bbbbbbbbbbbbbbbbbbbbbbbbbb";
    let mac_a = TestDevice::new("mac-a", 1);
    let mac_b = TestDevice::new("mac-b", 2);
    let recovery = TestDevice::new("recovery", 9);

    let bootstrap_body = serde_json::to_vec(&json!({
        "device_id": mac_a.id,
        "ed25519_pub": mac_a.pub_b64(),
        "recovery_pub": recovery.pub_b64(),
        "wrapped_cdk": "cdk-v1-wrapped"
    }))
    .unwrap();
    let resp = mac_a
        .send(
            &client,
            &base,
            Method::POST,
            &format!("/v1/chains/{chain}/bootstrap"),
            "",
            bootstrap_body,
            &[],
        )
        .await;
    assert_eq!(resp.status(), StatusCode::CREATED);

    let pair_open_body = serde_json::to_vec(&json!({
        "chain_tag": chain,
        "opener_payload": "spake2-msg-a"
    }))
    .unwrap();
    let open_resp = mac_a
        .send(
            &client,
            &base,
            Method::POST,
            "/v1/pair/open",
            "",
            pair_open_body,
            &[],
        )
        .await;
    assert_eq!(open_resp.status(), StatusCode::CREATED);
    let open_json: Value = open_resp.json().await.unwrap();
    let slot_id = open_json["slot_id"].as_str().unwrap().to_owned();
    let code = open_json["code"].as_str().unwrap().to_owned();

    let join_resp = client
        .post(format!("{base}/v1/pair/join"))
        .json(&json!({
            "code": code,
            "device_name": "Mac B",
            "ed25519_pub": mac_b.pub_b64(),
            "joiner_payload": "spake2-msg-b"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(join_resp.status(), StatusCode::OK);
    let join_json: Value = join_resp.json().await.unwrap();
    assert_eq!(join_json["opener_payload"], "spake2-msg-a");

    let confirm_body = serde_json::to_vec(&json!({
        "chain_tag": chain,
        "new_device_id": mac_b.id,
        "confirm_bundle": "encrypted-cdk-for-b",
        "wrapped_cdk": "cdk-v1-b"
    }))
    .unwrap();
    let confirm_resp = mac_a
        .send(
            &client,
            &base,
            Method::POST,
            &format!("/v1/pair/{slot_id}/confirm"),
            "",
            confirm_body,
            &[],
        )
        .await;
    assert_eq!(confirm_resp.status(), StatusCode::OK);

    let poll_resp = client
        .get(format!("{base}/v1/pair/{slot_id}/poll?consume=true"))
        .send()
        .await
        .unwrap();
    assert_eq!(poll_resp.status(), StatusCode::OK);
    let poll_json: Value = poll_resp.json().await.unwrap();
    assert_eq!(poll_json["status"], "confirmed");
    assert_eq!(poll_json["chain_tag"], chain);
    assert_eq!(poll_json["confirm_bundle"], "encrypted-cdk-for-b");

    let ws_path = format!("/v1/chains/{chain}/stream");
    let ts = now_ms();
    let sig = mac_b.sign("GET", &ws_path, ts, &[]);
    let ws_url = format!(
        "{}?session_id=sess-b-1",
        format!("{base}{ws_path}").replacen("http://", "ws://", 1)
    );
    let mut ws_req = ws_url.into_client_request().unwrap();
    ws_req
        .headers_mut()
        .insert("x-ardia-device", HeaderValue::from_str(&mac_b.id).unwrap());
    ws_req.headers_mut().insert(
        "x-ardia-timestamp",
        HeaderValue::from_str(&ts.to_string()).unwrap(),
    );
    ws_req
        .headers_mut()
        .insert("x-ardia-signature", HeaderValue::from_str(&sig).unwrap());
    let (mut ws_b, _) = tokio_tungstenite::connect_async(ws_req).await.unwrap();

    let first_msg = ws_b.next().await.unwrap().unwrap().into_text().unwrap();
    let hello_frame: ServerFrame = serde_json::from_str(&first_msg).unwrap();
    assert!(matches!(
        hello_frame,
        ServerFrame::Hello {
            log_epoch: 1,
            key_epoch: 1,
            ..
        }
    ));

    let cloned_url = format!(
        "{}?session_id=sess-b-2",
        format!("{base}{ws_path}").replacen("http://", "ws://", 1)
    );
    let ts2 = now_ms();
    let sig2 = mac_b.sign("GET", &ws_path, ts2, &[]);
    let mut cloned_req = cloned_url.into_client_request().unwrap();
    cloned_req
        .headers_mut()
        .insert("x-ardia-device", HeaderValue::from_str(&mac_b.id).unwrap());
    cloned_req.headers_mut().insert(
        "x-ardia-timestamp",
        HeaderValue::from_str(&ts2.to_string()).unwrap(),
    );
    cloned_req
        .headers_mut()
        .insert("x-ardia-signature", HeaderValue::from_str(&sig2).unwrap());
    let cloned_err = tokio_tungstenite::connect_async(cloned_req)
        .await
        .unwrap_err();
    assert!(cloned_err.to_string().contains("409"));

    let payload = vec![b'N', b'N', b'S', b'1', 1, 2, 3, 4];
    let file_id = "cccccccccccccccccccccccccc";
    let push_path = format!("/v1/chains/{chain}/scopes/{scope}/ops");
    let started = Instant::now();
    let push_resp = mac_a
        .send(
            &client,
            &base,
            Method::POST,
            &push_path,
            "",
            payload.clone(),
            &[
                ("x-ardia-file-id", file_id),
                ("x-ardia-client-seq", "1"),
                ("x-ardia-expected-prev-seq", "0"),
                ("x-ardia-sha256", &sha256_hex(&payload)),
            ],
        )
        .await;
    assert_eq!(push_resp.status(), StatusCode::CREATED);

    let delivered = tokio::time::timeout(Duration::from_secs(2), ws_b.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap()
        .into_text()
        .unwrap();
    let elapsed = started.elapsed();
    assert!(elapsed < Duration::from_millis(500));
    let op_frame: ServerFrame = serde_json::from_str(&delivered).unwrap();
    match op_frame {
        ServerFrame::Op {
            scope_tag,
            server_seq,
            file_id: fid,
            inline_b64,
            ..
        } => {
            assert_eq!(scope_tag, scope);
            assert_eq!(server_seq, 1);
            assert_eq!(fid, file_id);
            assert_eq!(STANDARD.decode(inline_b64.unwrap()).unwrap(), payload);
        }
        other => panic!("unexpected frame: {other:?}"),
    }

    let retry_resp = mac_a
        .send(
            &client,
            &base,
            Method::POST,
            &push_path,
            "",
            payload.clone(),
            &[
                ("x-ardia-file-id", file_id),
                ("x-ardia-client-seq", "1"),
                ("x-ardia-sha256", &sha256_hex(&payload)),
            ],
        )
        .await;
    assert_eq!(retry_resp.status(), StatusCode::OK);
    let retry_json: Value = retry_resp.json().await.unwrap();
    assert_eq!(retry_json["already_have"], true);

    let diverged = vec![b'N', b'N', b'S', b'1', 9, 9, 9, 9];
    let reused_resp = mac_a
        .send(
            &client,
            &base,
            Method::POST,
            &push_path,
            "",
            diverged.clone(),
            &[
                ("x-ardia-file-id", "dddddddddddddddddddddddddd"),
                ("x-ardia-client-seq", "1"),
                ("x-ardia-sha256", &sha256_hex(&diverged)),
            ],
        )
        .await;
    assert_eq!(reused_resp.status(), StatusCode::CONFLICT);
    let reused_json: Value = reused_resp.json().await.unwrap();
    assert_eq!(reused_json["error"], "seq_reused");
    assert_eq!(reused_json["highest_seq"], 1);

    let snap_bytes = vec![b'N', b'N', b'S', b'1', 42, 43, 44, 45];
    let compact_body = serde_json::to_vec(&json!({
        "expected_floor": 0,
        "new_floor": 1,
        "snapshot_file_id": "eeeeeeeeeeeeeeeeeeeeeeeeee",
        "cutoff_hlc": "000000100.0000.mac-a",
        "snapshot_b64": STANDARD.encode(&snap_bytes),
    }))
    .unwrap();
    let compact_resp = mac_a
        .send(
            &client,
            &base,
            Method::POST,
            &format!("/v1/chains/{chain}/scopes/{scope}/compact"),
            "",
            compact_body,
            &[],
        )
        .await;
    assert_eq!(compact_resp.status(), StatusCode::OK);

    let stale_push = mac_b
        .send(
            &client,
            &base,
            Method::POST,
            &push_path,
            "",
            diverged.clone(),
            &[
                ("x-ardia-file-id", "ffffffffffffffffffffffffff"),
                ("x-ardia-client-seq", "1"),
                ("x-ardia-cursor-seq", "0"),
                ("x-ardia-sha256", &sha256_hex(&diverged)),
            ],
        )
        .await;
    assert_eq!(stale_push.status(), StatusCode::CONFLICT);
    let stale_json: Value = stale_push.json().await.unwrap();
    assert_eq!(stale_json["error"], "catch_up_required");
    assert_eq!(stale_json["floor_seq"], 1);
    assert_eq!(stale_json["snapshot_id"], "eeeeeeeeeeeeeeeeeeeeeeeeee");

    let snap_blob = mac_b
        .send(
            &client,
            &base,
            Method::GET,
            &format!("/v1/chains/{chain}/scopes/{scope}/blobs/eeeeeeeeeeeeeeeeeeeeeeeeee"),
            "",
            Vec::new(),
            &[],
        )
        .await;
    assert_eq!(snap_blob.status(), StatusCode::OK);
    assert_eq!(
        snap_blob.bytes().await.unwrap().as_ref(),
        snap_bytes.as_slice()
    );

    let new_epoch = state.store.bump_log_epoch(chain).await.unwrap();
    assert_eq!(new_epoch, 2);
    let old_epoch_pull = mac_a
        .send(
            &client,
            &base,
            Method::GET,
            &push_path,
            "since=1&epoch=1",
            Vec::new(),
            &[],
        )
        .await;
    assert_eq!(old_epoch_pull.status(), StatusCode::CONFLICT);
    let ep_json: Value = old_epoch_pull.json().await.unwrap();
    assert_eq!(ep_json["error"], "epoch_changed");
    assert_eq!(ep_json["log_epoch"], 2);

    let revoke_resp = mac_a
        .send(
            &client,
            &base,
            Method::DELETE,
            &format!("/v1/chains/{chain}/devices/{}", mac_b.id),
            "",
            Vec::new(),
            &[],
        )
        .await;
    assert_eq!(revoke_resp.status(), StatusCode::OK);

    let mut saw_revoked = false;
    for _ in 0..4 {
        if let Ok(Some(Ok(msg))) = tokio::time::timeout(Duration::from_secs(1), ws_b.next()).await
            && let Ok(text) = msg.into_text()
            && text.contains("revoked")
        {
            saw_revoked = true;
            break;
        }
    }
    assert!(saw_revoked);

    let after_revoke = mac_b
        .send(
            &client,
            &base,
            Method::GET,
            &format!("/v1/chains/{chain}/hello"),
            "",
            Vec::new(),
            &[],
        )
        .await;
    assert_eq!(after_revoke.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn quota_enforced_with_413_and_recovery_root_re_enrolls_device() {
    let mut cfg = RelayConfig::for_tests("http://127.0.0.1:4321".to_owned());
    cfg.quota_bytes = 64;
    let (base, _state) = start_test_relay(cfg).await;
    let client = Client::new();
    let chain = "22222222222222222222222222";
    let scope = "33333333333333333333333333";
    let dev = TestDevice::new("mac-1", 11);
    let recovery = TestDevice::new("recovery", 12);

    let body = serde_json::to_vec(&json!({
        "device_id": dev.id,
        "ed25519_pub": dev.pub_b64(),
        "recovery_pub": recovery.pub_b64(),
    }))
    .unwrap();
    let r = dev
        .send(
            &client,
            &base,
            Method::POST,
            &format!("/v1/chains/{chain}/bootstrap"),
            "",
            body,
            &[],
        )
        .await;
    assert_eq!(r.status(), StatusCode::CREATED);

    let big = vec![7u8; 100];
    let r2 = dev
        .send(
            &client,
            &base,
            Method::POST,
            &format!("/v1/chains/{chain}/scopes/{scope}/ops"),
            "",
            big.clone(),
            &[
                ("x-ardia-file-id", "44444444444444444444444444"),
                ("x-ardia-client-seq", "1"),
                ("x-ardia-sha256", &sha256_hex(&big)),
            ],
        )
        .await;
    assert_eq!(r2.status(), StatusCode::PAYLOAD_TOO_LARGE);

    let fresh = TestDevice::new("mac-fresh", 13);
    let rec_body = serde_json::to_vec(&json!({
        "device_id": fresh.id,
        "ed25519_pub": fresh.pub_b64(),
    }))
    .unwrap();
    let rec_resp = recovery
        .send(
            &client,
            &base,
            Method::POST,
            &format!("/v1/chains/{chain}/recover"),
            "",
            rec_body,
            &[],
        )
        .await;
    assert_eq!(rec_resp.status(), StatusCode::OK);

    let hello = fresh
        .send(
            &client,
            &base,
            Method::GET,
            &format!("/v1/chains/{chain}/hello"),
            "",
            Vec::new(),
            &[],
        )
        .await;
    assert_eq!(hello.status(), StatusCode::OK);
}
