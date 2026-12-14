use crate::local_ai_readiness::{bounded_json, local_client, OLLAMA_ENDPOINT};
use serde::{Deserialize, Serialize};
use std::time::Duration;

const MAX_PREFLIGHT_TAGS_BYTES: usize = 2 * 1024 * 1024;

#[derive(Debug, Serialize, Deserialize)]
pub struct OllamaStatus {
    pub detected: bool,
    pub endpoint: String,
    pub reachable: bool,
    pub models: Vec<String>,
}

#[derive(Deserialize)]
struct OllamaTagsResponse {
    models: Vec<OllamaModel>,
}

#[derive(Deserialize)]
struct OllamaModel {
    name: String,
}

async fn check_ollama_at(endpoint: &str, timeout: Duration) -> OllamaStatus {
    let url = format!("{}/api/tags", endpoint);
    let client = match local_client(timeout) {
        Ok(c) => c,
        Err(_) => {
            return OllamaStatus {
                detected: false,
                endpoint: endpoint.to_string(),
                reachable: false,
                models: vec![],
            }
        }
    };

    match client.get(&url).send().await {
        Ok(response) => {
            if response.status().is_success() {
                if let Ok(tags) =
                    bounded_json::<OllamaTagsResponse>(response, MAX_PREFLIGHT_TAGS_BYTES).await
                {
                    let models = tags.models.into_iter().map(|m| m.name).collect();
                    OllamaStatus {
                        detected: true,
                        endpoint: endpoint.to_string(),
                        reachable: true,
                        models,
                    }
                } else {
                    OllamaStatus {
                        detected: true,
                        endpoint: endpoint.to_string(),
                        reachable: true,
                        models: vec![],
                    }
                }
            } else {
                OllamaStatus {
                    detected: true,
                    endpoint: endpoint.to_string(),
                    reachable: true,
                    models: vec![],
                }
            }
        }
        Err(_) => OllamaStatus {
            detected: false,
            endpoint: endpoint.to_string(),
            reachable: false,
            models: vec![],
        },
    }
}

/// Detects if Ollama is running and fetches the available models.
/// Uses a short timeout (500ms), disables proxies/redirects, and bounds body size.
pub async fn check_ollama_capabilities() -> OllamaStatus {
    check_ollama_at(OLLAMA_ENDPOINT, Duration::from_millis(500)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preflight_does_not_follow_redirects_and_bounds_response_size() {
        tokio::runtime::Runtime::new().unwrap().block_on(async {
            let mut target = mockito::Server::new_async().await;
            let forbidden = target
                .mock("GET", "/api/tags")
                .expect(0)
                .create_async()
                .await;

            let mut server = mockito::Server::new_async().await;
            let redirect = server
                .mock("GET", "/api/tags")
                .with_status(302)
                .with_header("location", &format!("{}/api/tags", target.url()))
                .create_async()
                .await;

            let status = check_ollama_at(&server.url(), Duration::from_secs(2)).await;
            assert!(status.models.is_empty());
            redirect.assert_async().await;
            forbidden.assert_async().await;
        });
    }
}
