//! Client for the dub worker (`resources/dub-worker/worker.py`).
//!
//! Same contract as the ASR worker (ADR-0011): JSON lines over stdin and stdout,
//! a `{"ready": true}` line first, then one answer per request, in order. A worker
//! that misses a deadline, sends a malformed or out-of-order answer, or exits is
//! killed and the client reports it dead; a request the worker answers with
//! `ok: false` fails alone and the worker stays usable.

use std::process::Stdio;
use std::time::Duration;

use serde_json::{json, Map, Value};
use thiserror::Error;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::time::timeout;

pub const PROTOCOL: u64 = 1;

#[derive(Debug, Error)]
pub enum WorkerError {
    #[error("could not start the dub worker: {0}")]
    Spawn(std::io::Error),
    #[error("the dub worker missed its {0:?} deadline")]
    Timeout(Duration),
    #[error("the dub worker exited")]
    Exited,
    #[error("the dub worker broke protocol: {0}")]
    Protocol(String),
    #[error("the dub worker is no longer running")]
    Dead,
    #[error("dub worker request failed: {0}")]
    Failed(String),
}

pub struct Worker {
    child: Child,
    stdin: ChildStdin,
    stdout: Lines<BufReader<ChildStdout>>,
    next_id: u64,
    dead: bool,
}

impl Worker {
    /// Start `command` (stdin, stdout and kill-on-drop are set here; stderr is
    /// inherited so the worker's logs reach the caller's) and wait for its ready
    /// line.
    pub async fn start(mut command: Command, ready_within: Duration) -> Result<Self, WorkerError> {
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true);
        let mut child = command.spawn().map_err(WorkerError::Spawn)?;
        let (Some(stdin), Some(stdout)) = (child.stdin.take(), child.stdout.take()) else {
            return Err(WorkerError::Protocol("no pipes".into()));
        };
        let mut worker = Self {
            child,
            stdin,
            stdout: BufReader::new(stdout).lines(),
            next_id: 1,
            dead: false,
        };
        let ready = worker.read(ready_within).await?;
        if ready.get("ready") != Some(&Value::Bool(true))
            || ready.get("protocol").and_then(Value::as_u64) != Some(PROTOCOL)
        {
            worker.kill().await;
            return Err(WorkerError::Protocol(format!(
                "unexpected greeting {ready}"
            )));
        }
        Ok(worker)
    }

    /// Send `op` with `params` (an object) and wait up to `deadline` for its answer.
    pub async fn request(
        &mut self,
        op: &str,
        params: Value,
        deadline: Duration,
    ) -> Result<Map<String, Value>, WorkerError> {
        if self.dead {
            return Err(WorkerError::Dead);
        }
        let id = self.next_id;
        self.next_id += 1;
        let mut message = match params {
            Value::Object(map) => map,
            Value::Null => Map::new(),
            other => {
                return Err(WorkerError::Protocol(format!(
                    "params must be an object: {other}"
                )))
            }
        };
        message.insert("id".into(), json!(id));
        message.insert("op".into(), json!(op));
        let mut line = Value::Object(message).to_string();
        line.push('\n');
        if self.stdin.write_all(line.as_bytes()).await.is_err() || self.stdin.flush().await.is_err()
        {
            self.kill().await;
            return Err(WorkerError::Exited);
        }
        let answer = self.read(deadline).await?;
        let Value::Object(answer) = answer else {
            self.kill().await;
            return Err(WorkerError::Protocol("answer is not an object".into()));
        };
        if answer.get("id").and_then(Value::as_u64) != Some(id) {
            self.kill().await;
            return Err(WorkerError::Protocol(format!(
                "answer for {:?}, expected {id}",
                answer.get("id")
            )));
        }
        match answer.get("ok") {
            Some(Value::Bool(true)) => Ok(answer),
            _ => Err(WorkerError::Failed(
                answer
                    .get("error")
                    .and_then(Value::as_str)
                    .unwrap_or("no error message")
                    .to_string(),
            )),
        }
    }

    /// Ask the worker to exit, killing it if it does not within `deadline`.
    pub async fn shutdown(mut self, deadline: Duration) {
        if !self.dead {
            let _ = self.request("shutdown", Value::Null, deadline).await;
        }
        let _ = timeout(deadline, self.child.wait()).await;
        self.kill().await;
    }

    async fn read(&mut self, deadline: Duration) -> Result<Value, WorkerError> {
        let line = match timeout(deadline, self.stdout.next_line()).await {
            Err(_) => {
                self.kill().await;
                return Err(WorkerError::Timeout(deadline));
            }
            Ok(Err(_)) | Ok(Ok(None)) => {
                self.kill().await;
                return Err(WorkerError::Exited);
            }
            Ok(Ok(Some(line))) => line,
        };
        serde_json::from_str(&line).map_err(|_| {
            self.dead = true;
            let _ = self.child.start_kill();
            WorkerError::Protocol("malformed answer".into())
        })
    }

    async fn kill(&mut self) {
        self.dead = true;
        let _ = self.child.kill().await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHORT: Duration = Duration::from_secs(5);

    /// A scripted worker in sh: answers by request number, and misbehaves when a
    /// request names `hang`, `die`, `garbage`, `wrongid` or `fail`.
    fn fake(greeting: &str) -> Command {
        let script = format!(
            r#"echo '{greeting}'
n=0
while read -r line; do
  n=$((n+1))
  case "$line" in
    *hang*) sleep 30 ;;
    *die*) exit 3 ;;
    *garbage*) echo 'not json' ;;
    *wrongid*) echo '{{"id":99,"ok":true}}' ;;
    *fail*) echo "{{\"id\":$n,\"ok\":false,\"error\":\"boom\"}}" ;;
    *shutdown*) echo "{{\"id\":$n,\"ok\":true}}"; exit 0 ;;
    *) echo "{{\"id\":$n,\"ok\":true,\"value\":7}}" ;;
  esac
done"#
        );
        let mut command = Command::new("sh");
        command.arg("-c").arg(script);
        command
    }

    const READY: &str = r#"{"ready":true,"protocol":1}"#;

    #[tokio::test]
    async fn answers_come_back_in_order_and_failures_keep_the_worker() {
        let mut worker = Worker::start(fake(READY), SHORT).await.unwrap();
        let answer = worker
            .request("echo", json!({"x": 1}), SHORT)
            .await
            .unwrap();
        assert_eq!(answer["value"], 7);
        let failed = worker.request("fail", Value::Null, SHORT).await;
        assert!(matches!(failed, Err(WorkerError::Failed(ref m)) if m == "boom"));
        let again = worker.request("echo", Value::Null, SHORT).await.unwrap();
        assert_eq!(again["id"], 3);
        worker.shutdown(SHORT).await;
    }

    #[tokio::test]
    async fn a_wrong_greeting_is_refused() {
        let result = Worker::start(fake(r#"{"ready":true,"protocol":9}"#), SHORT).await;
        assert!(matches!(result, Err(WorkerError::Protocol(_))));
    }

    #[tokio::test]
    async fn a_hung_worker_is_killed_at_its_deadline() {
        let mut worker = Worker::start(fake(READY), SHORT).await.unwrap();
        let result = worker
            .request("hang", Value::Null, Duration::from_millis(200))
            .await;
        assert!(matches!(result, Err(WorkerError::Timeout(_))));
        let after = worker.request("echo", Value::Null, SHORT).await;
        assert!(matches!(after, Err(WorkerError::Dead)));
    }

    #[tokio::test]
    async fn exits_garbage_and_wrong_ids_end_the_worker() {
        for (op, expect_exit) in [("die", true), ("garbage", false), ("wrongid", false)] {
            let mut worker = Worker::start(fake(READY), SHORT).await.unwrap();
            let result = worker.request(op, Value::Null, SHORT).await;
            match result {
                Err(WorkerError::Exited) => assert!(expect_exit, "{op}"),
                Err(WorkerError::Protocol(_)) => assert!(!expect_exit, "{op}"),
                other => panic!("{op}: {other:?}"),
            }
            assert!(matches!(
                worker.request("echo", Value::Null, SHORT).await,
                Err(WorkerError::Dead)
            ));
        }
    }

    #[tokio::test]
    async fn a_missing_program_fails_to_spawn() {
        let result = Worker::start(Command::new("/nonexistent/dub-worker"), SHORT).await;
        assert!(matches!(result, Err(WorkerError::Spawn(_))));
    }
}
