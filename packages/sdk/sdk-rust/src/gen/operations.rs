use std::collections::HashMap;
use crate::client::{Client, Response, Transport};

fn encode_component(value: &str) -> String {
	let mut encoded = String::new();
	for byte in value.bytes() {
		if byte.is_ascii_alphanumeric() || b"-_.~".contains(&byte) { encoded.push(byte as char); }
		else { encoded.push_str(&format!("%{:02X}", byte)); }
	}
	encoded
}

fn path_segment(value: &str) -> Result<String, String> {
	if value == "." || value == ".." { return Err("Dot segments are not valid path parameters".into()); }
	Ok(encode_component(value))
}

fn append_query(url: &mut String, params: &HashMap<String, String>, name: &str, required: bool) -> Result<(), String> {
	let value = params.get(name);
	if required && value.is_none_or(|v| v.is_empty()) {
		return Err(format!("Missing required query parameter: {}", name));
	}
	if let Some(value) = value {
		url.push(if url.contains('?') { '&' } else { '?' });
		url.push_str(&encode_component(name));
		url.push('=');
		url.push_str(&encode_component(value));
	}
	Ok(())
}

pub fn no_query() -> HashMap<String, String> {
	HashMap::new()
}

pub fn acceptWorkspaceInvite<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/invites/accept");
	client.request("POST", &resolved_path, body)
}

pub fn addGuardrailKeys<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/guardrails/{}/keys/add", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn addGuardrailMembers<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/guardrails/{}/members/add", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn addWorkspaceMembers<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workspaces/{}/members/add", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn applyPresetUpstreamVersion<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/presets/{}/upstream", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn approveWorkspaceJoinRequest<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workspaces/{}/join-requests/{}/approve", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?, path_segment(path.get("request_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn calculatePricing<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/pricing/calculate");
	client.request("POST", &resolved_path, body)
}

pub fn cancelBatch<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/batches/{}/cancel", path_segment(path.get("batch_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn cancelBatchAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/batch/{}/cancel", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn cancelResponse<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/responses/{}/cancel", path_segment(path.get("response_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn cancelVideo<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/videos/{}/cancel", path_segment(path.get("video_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn cancelVideoAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/video/generations/{}/cancel", path_segment(path.get("video_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn closeLiveSession<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/live/sessions/{}/close", path_segment(path.get("session_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn createAnthropicMessage<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/messages");
	client.request("POST", &resolved_path, body)
}

pub fn createApiKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/keys");
	client.request("POST", &resolved_path, body)
}

pub fn createBatch<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/batches");
	client.request("POST", &resolved_path, body)
}

pub fn createBatchAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/batch");
	client.request("POST", &resolved_path, body)
}

pub fn createChatCompletion<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/chat/completions");
	client.request("POST", &resolved_path, body)
}

pub fn createClassifier<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/classifiers");
	client.request("POST", &resolved_path, body)
}

pub fn createCreditTopup<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/credits/topups");
	client.request("POST", &resolved_path, body)
}

pub fn createDataContributionClassifier<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/data-contribution/classifiers");
	client.request("POST", &resolved_path, body)
}

pub fn createDepartmentBudget<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/department-budgets");
	client.request("POST", &resolved_path, body)
}

pub fn createDynamicRoute<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/routing/dynamic-routes");
	client.request("POST", &resolved_path, body)
}

pub fn createEmbedding<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/embeddings");
	client.request("POST", &resolved_path, body)
}

pub fn createExtraction<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/extractions");
	client.request("POST", &resolved_path, body)
}

pub fn createGatewayFeedback<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/feedback");
	client.request("POST", &resolved_path, body)
}

pub fn createGatewayObservabilityEvent<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/events");
	client.request("POST", &resolved_path, body)
}

pub fn createGuardrail<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/guardrails");
	client.request("POST", &resolved_path, body)
}

pub fn createImage<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/images/generations");
	client.request("POST", &resolved_path, body)
}

pub fn createImageEdit<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/images/edits");
	client.request("POST", &resolved_path, body)
}

pub fn createLiveSession<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/live/sessions");
	client.request("POST", &resolved_path, body)
}

pub fn createManagementKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/management-keys");
	client.request("POST", &resolved_path, body)
}

pub fn createModeration<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/moderations");
	client.request("POST", &resolved_path, body)
}

pub fn createOAuthClient<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/oauth-clients");
	client.request("POST", &resolved_path, body)
}

pub fn createObservabilityDestination<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/observability/destinations");
	client.request("POST", &resolved_path, body)
}

pub fn createOcr<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/ocr");
	client.request("POST", &resolved_path, body)
}

pub fn createParse<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/parse");
	client.request("POST", &resolved_path, body)
}

pub fn createPreset<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/presets");
	client.request("POST", &resolved_path, body)
}

pub fn createPresetTestRun<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/preset-test-runs");
	client.request("POST", &resolved_path, body)
}

pub fn createPrivateModel<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/private-models");
	client.request("POST", &resolved_path, body)
}

pub fn createProviderCredential<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/byok");
	client.request("POST", &resolved_path, body)
}

pub fn createRateLimitAssignment<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/rate-limits/assignments");
	client.request("POST", &resolved_path, body)
}

pub fn createRateLimitPolicy<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/rate-limits/policies");
	client.request("POST", &resolved_path, body)
}

pub fn createRealtimeSession<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/audio/realtime/sessions");
	client.request("POST", &resolved_path, body)
}

pub fn createRerank<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/rerank");
	client.request("POST", &resolved_path, body)
}

pub fn createResponse<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/responses");
	client.request("POST", &resolved_path, body)
}

pub fn createSpeech<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/audio/speech");
	client.request("POST", &resolved_path, body)
}

pub fn createSpendRule<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/spend-rules");
	client.request("POST", &resolved_path, body)
}

pub fn createThreeD<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/3d");
	client.request("POST", &resolved_path, body)
}

pub fn createTranscription<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/audio/transcriptions");
	client.request("POST", &resolved_path, body)
}

pub fn createTranslation<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/audio/translations");
	client.request("POST", &resolved_path, body)
}

pub fn createVideo<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/videos");
	client.request("POST", &resolved_path, body)
}

pub fn createVideoAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/video/generations");
	client.request("POST", &resolved_path, body)
}

pub fn createVideoDownloadUrl<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/videos/{}/download_url", path_segment(path.get("video_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn createVideoDownloadUrlAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/video/generations/{}/download_url", path_segment(path.get("video_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn createWebhookEndpoint<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/webhook-endpoints");
	client.request("POST", &resolved_path, body)
}

pub fn createWorkloadIdentityPolicy<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/workload-identity/policies");
	client.request("POST", &resolved_path, body)
}

pub fn createWorkspace<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/workspaces");
	client.request("POST", &resolved_path, body)
}

pub fn createWorkspaceBudget<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/budgets");
	client.request("POST", &resolved_path, body)
}

pub fn createWorkspaceDepartment<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/identity/departments");
	client.request("POST", &resolved_path, body)
}

pub fn createWorkspaceGroupMapping<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/identity/group-mappings");
	client.request("POST", &resolved_path, body)
}

pub fn createWorkspaceInvite<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workspaces/{}/invites", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn createWorkspaceNotificationDestination<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/notifications/destinations");
	client.request("POST", &resolved_path, body)
}

pub fn createWorkspaceScimToken<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/identity/scim/tokens");
	client.request("POST", &resolved_path, body)
}

pub fn deleteApiKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/keys/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteClassifier<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/classifiers/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteDataContributionClassifier<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/data-contribution/classifiers/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteDepartmentBudget<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/department-budgets/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteDynamicRoute<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = format!("/routing/dynamic-routes/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	append_query(&mut resolved_path, path, "confirm_name", false)?;
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteGuardrail<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/guardrails/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteManagementKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/management-keys/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteOAuthClient<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/oauth-clients/{}", path_segment(path.get("client_id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteObservabilityDestination<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/observability/destinations/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deletePreset<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = format!("/presets/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	append_query(&mut resolved_path, path, "confirm_name", false)?;
	client.request("DELETE", &resolved_path, body)
}

pub fn deletePresetLabel<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/presets/{}/labels/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?, path_segment(path.get("label").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deletePrivateModel<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/private-models/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteProviderCredential<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/byok/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteRateLimitAssignment<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/rate-limits/assignments/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteRateLimitPolicy<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/rate-limits/policies/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteSpendRule<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/spend-rules/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteUserDataFile<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/files/{}", path_segment(path.get("file_id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteVideo<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/videos/{}", path_segment(path.get("video_id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteVideoAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/video/generations/{}", path_segment(path.get("video_id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteWebhookEndpoint<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/webhook-endpoints/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteWorkloadIdentityPolicy<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workload-identity/policies/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteWorkspace<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workspaces/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteWorkspaceBudget<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/budgets/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteWorkspaceDepartment<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/identity/departments/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteWorkspaceDepartmentMember<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/identity/departments/{}/members/{}", path_segment(path.get("departmentId").map(String::as_str).unwrap_or_default())?, path_segment(path.get("userId").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteWorkspaceGroupMapping<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/identity/group-mappings/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteWorkspaceInvite<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workspaces/{}/invites/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?, path_segment(path.get("invite_id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deleteWorkspaceNotificationDestination<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/notifications/destinations/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn deployDynamicRouteVersion<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/routing/dynamic-routes/{}/versions/{}/deploy", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?, path_segment(path.get("version").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn exportAnalyticsCsv<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/analytics/export");
	append_query(&mut resolved_path, path, "byok", false)?;
	append_query(&mut resolved_path, path, "date", false)?;
	append_query(&mut resolved_path, path, "end_user_id", false)?;
	append_query(&mut resolved_path, path, "endpoint", false)?;
	append_query(&mut resolved_path, path, "key_id", false)?;
	append_query(&mut resolved_path, path, "label_key", false)?;
	append_query(&mut resolved_path, path, "label_value", false)?;
	append_query(&mut resolved_path, path, "model", false)?;
	append_query(&mut resolved_path, path, "provider", false)?;
	append_query(&mut resolved_path, path, "success", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn finalizeRealtimeSession<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/audio/realtime/sessions/{}/finalize", path_segment(path.get("session_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn forkPreset<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/presets/{}/fork", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn generateMusic<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/music/generate");
	client.request("POST", &resolved_path, body)
}

pub fn generateMusicAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/music/generations");
	client.request("POST", &resolved_path, body)
}

pub fn getActivity<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/activity");
	append_query(&mut resolved_path, path, "days", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "workspace_id", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn getActivityAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/analytics");
	append_query(&mut resolved_path, path, "byok", false)?;
	append_query(&mut resolved_path, path, "date", false)?;
	append_query(&mut resolved_path, path, "end_user_id", false)?;
	append_query(&mut resolved_path, path, "endpoint", false)?;
	append_query(&mut resolved_path, path, "key_id", false)?;
	append_query(&mut resolved_path, path, "label_key", false)?;
	append_query(&mut resolved_path, path, "label_value", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "model", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "provider", false)?;
	append_query(&mut resolved_path, path, "success", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn getApiKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/keys/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getAutoRoutingSettings<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/routing/auto");
	client.request("GET", &resolved_path, body)
}

pub fn getClassifier<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/classifiers/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getCredits<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/credits");
	append_query(&mut resolved_path, path, "workspace_id", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn getCreditTopup<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/credits/topups/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getCurrentApiKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/key");
	client.request("GET", &resolved_path, body)
}

pub fn getDataContributionSettings<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/data-contribution");
	client.request("GET", &resolved_path, body)
}

pub fn getDepartmentBudget<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/department-budgets/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getDynamicRoute<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/routing/dynamic-routes/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getGatewayRequestLog<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/logs/{}", path_segment(path.get("requestId").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getGeneration<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/generations");
	append_query(&mut resolved_path, path, "id", true)?;
	client.request("GET", &resolved_path, body)
}

pub fn getGuardrail<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/guardrails/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getHealth<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/health");
	client.request("GET", &resolved_path, body)
}

pub fn getLiveSession<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/live/sessions/{}", path_segment(path.get("session_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getManagementKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/management-keys/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getMe<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/me");
	client.request("GET", &resolved_path, body)
}

pub fn getMusicGeneration<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/music/generate/{}", path_segment(path.get("music_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getMusicGenerationAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/music/generations/{}", path_segment(path.get("music_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getMyProfile<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/me/profile");
	client.request("GET", &resolved_path, body)
}

pub fn getOAuthClient<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/oauth-clients/{}", path_segment(path.get("client_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getObservabilityDestination<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/observability/destinations/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getObservabilityLoggingPolicy<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/observability/logging-policy");
	client.request("GET", &resolved_path, body)
}

pub fn getPreset<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/presets/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getPresetPublisher<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/presets/publisher");
	client.request("GET", &resolved_path, body)
}

pub fn getPresetTestRun<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/preset-test-runs/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getPrivateModel<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/private-models/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getProviderCredential<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/byok/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getProviderDerankStatus<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = format!("/health/providers/{}/derank", path_segment(path.get("provider_id").map(String::as_str).unwrap_or_default())?);
	append_query(&mut resolved_path, path, "fetch_limit", false)?;
	append_query(&mut resolved_path, path, "max_pairs", false)?;
	append_query(&mut resolved_path, path, "window_hours", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn getRateLimitAssignment<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/rate-limits/assignments/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getRateLimitPolicy<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/rate-limits/policies/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getRateLimitTier<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/rate-limits/tier");
	client.request("GET", &resolved_path, body)
}

pub fn getResponse<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/responses/{}", path_segment(path.get("response_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getSpendRule<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/spend-rules/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getThreeDContent<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/3d/{}/content", path_segment(path.get("job_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getThreeDJob<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/3d/{}", path_segment(path.get("job_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getTranscriptionModel<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/audio/transcriptions/models/{}/{}", path_segment(path.get("author").map(String::as_str).unwrap_or_default())?, path_segment(path.get("slug").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getVideo<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/videos/{}", path_segment(path.get("video_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getVideoAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/video/generations/{}", path_segment(path.get("video_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getVideoContent<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/videos/{}/content", path_segment(path.get("video_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getVideoContentAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/video/generations/{}/content", path_segment(path.get("video_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getWebhookEndpoint<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/webhook-endpoints/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getWorkloadIdentityPolicy<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workload-identity/policies/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getWorkspace<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workspaces/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getWorkspaceBudget<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/budgets/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn getWorkspaceDirectory<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/identity/directory");
	client.request("GET", &resolved_path, body)
}

pub fn getWorkspaceNotificationSettings<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/notifications/settings");
	client.request("GET", &resolved_path, body)
}

pub fn getWorkspaceScim<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/identity/scim");
	client.request("GET", &resolved_path, body)
}

pub fn getWorkspaceSettings<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/settings");
	client.request("GET", &resolved_path, body)
}

pub fn getWorkspaceSso<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/identity/sso");
	client.request("GET", &resolved_path, body)
}

pub fn invalidateApiKeyCache<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/keys/{}/invalidate", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn liftSpendBlock<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/spend-blocks/{}/lift", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn listApiKeys<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/keys");
	append_query(&mut resolved_path, path, "include_disabled", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "workspace_id", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listAuthorizedApps<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/me/authorized-apps");
	client.request("GET", &resolved_path, body)
}

pub fn listBatchCapabilities<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/batches/capabilities");
	client.request("GET", &resolved_path, body)
}

pub fn listBatchCapabilitiesAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/batch/capabilities");
	client.request("GET", &resolved_path, body)
}

pub fn listBatches<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/batches");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	append_query(&mut resolved_path, path, "statuses", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listBatchesAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/batch");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	append_query(&mut resolved_path, path, "statuses", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listBatchFiles<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/batches/files");
	client.request("GET", &resolved_path, body)
}

pub fn listBatchFilesAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/batch/files");
	client.request("GET", &resolved_path, body)
}

pub fn listBatchModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/batches/models");
	append_query(&mut resolved_path, path, "params", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listBatchModelsAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/batch/models");
	client.request("GET", &resolved_path, body)
}

pub fn listBatchRequests<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = format!("/batches/{}/requests", path_segment(path.get("batch_id").map(String::as_str).unwrap_or_default())?);
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listBatchRequestsAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = format!("/batch/{}/requests", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listClassifiers<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/classifiers");
	client.request("GET", &resolved_path, body)
}

pub fn listDataModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/data/models");
	append_query(&mut resolved_path, path, "feed", false)?;
	append_query(&mut resolved_path, path, "format", false)?;
	append_query(&mut resolved_path, path, "id", false)?;
	append_query(&mut resolved_path, path, "include_hidden", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "model_id", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "organisation", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listDepartmentBudgets<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/department-budgets");
	append_query(&mut resolved_path, path, "department_id", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listDynamicRoutes<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/routing/dynamic-routes");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listEmbeddingModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/embeddings/models");
	append_query(&mut resolved_path, path, "params", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listEndpoints<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/endpoints");
	client.request("GET", &resolved_path, body)
}

pub fn listFiles<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/files");
	client.request("GET", &resolved_path, body)
}

pub fn listGatewayFeedback<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/feedback");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "preset_id", false)?;
	append_query(&mut resolved_path, path, "rating", false)?;
	append_query(&mut resolved_path, path, "request_id", false)?;
	append_query(&mut resolved_path, path, "session_id", false)?;
	append_query(&mut resolved_path, path, "since", false)?;
	append_query(&mut resolved_path, path, "test_run_id", false)?;
	append_query(&mut resolved_path, path, "until", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listGatewayObservabilityEvents<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/events");
	append_query(&mut resolved_path, path, "category", false)?;
	append_query(&mut resolved_path, path, "event", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "preset_id", false)?;
	append_query(&mut resolved_path, path, "request_id", false)?;
	append_query(&mut resolved_path, path, "session_id", false)?;
	append_query(&mut resolved_path, path, "test_run_id", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listGatewayRequestLogs<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/logs");
	append_query(&mut resolved_path, path, "endpoint", false)?;
	append_query(&mut resolved_path, path, "error_code", false)?;
	append_query(&mut resolved_path, path, "from", false)?;
	append_query(&mut resolved_path, path, "key_id", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "model", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "provider", false)?;
	append_query(&mut resolved_path, path, "request_id", false)?;
	append_query(&mut resolved_path, path, "session_id", false)?;
	append_query(&mut resolved_path, path, "since", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	append_query(&mut resolved_path, path, "to", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listGuardrailKeys<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/guardrails/{}/keys", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn listGuardrailMembers<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/guardrails/{}/members", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn listGuardrails<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/guardrails");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listImageModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/images/models");
	append_query(&mut resolved_path, path, "params", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listManagementKeys<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/management-keys");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listModelEndpoints<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = format!("/models/{}/{}/endpoints", path_segment(path.get("author").map(String::as_str).unwrap_or_default())?, path_segment(path.get("slug").map(String::as_str).unwrap_or_default())?);
	append_query(&mut resolved_path, path, "availability", false)?;
	append_query(&mut resolved_path, path, "capability_status", false)?;
	append_query(&mut resolved_path, path, "model_routing_status", false)?;
	append_query(&mut resolved_path, path, "provider", false)?;
	append_query(&mut resolved_path, path, "provider_availability_reason", false)?;
	append_query(&mut resolved_path, path, "provider_availability_status", false)?;
	append_query(&mut resolved_path, path, "provider_routing_status", false)?;
	append_query(&mut resolved_path, path, "provider_status", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	append_query(&mut resolved_path, path, "supported_parameters", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/models");
	append_query(&mut resolved_path, path, "availability", false)?;
	append_query(&mut resolved_path, path, "capability_status", false)?;
	append_query(&mut resolved_path, path, "endpoints", false)?;
	append_query(&mut resolved_path, path, "feed", false)?;
	append_query(&mut resolved_path, path, "format", false)?;
	append_query(&mut resolved_path, path, "gateway_available_only", false)?;
	append_query(&mut resolved_path, path, "include", false)?;
	append_query(&mut resolved_path, path, "input_modalities", false)?;
	append_query(&mut resolved_path, path, "input_modality", false)?;
	append_query(&mut resolved_path, path, "input_types", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "maximum_input_price_per_million", false)?;
	append_query(&mut resolved_path, path, "minimum_context_tokens", false)?;
	append_query(&mut resolved_path, path, "model_routing_status", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "organisation", false)?;
	append_query(&mut resolved_path, path, "output_modalities", false)?;
	append_query(&mut resolved_path, path, "output_types", false)?;
	append_query(&mut resolved_path, path, "params", false)?;
	append_query(&mut resolved_path, path, "provider", false)?;
	append_query(&mut resolved_path, path, "provider_availability_reason", false)?;
	append_query(&mut resolved_path, path, "provider_availability_status", false)?;
	append_query(&mut resolved_path, path, "provider_routing_status", false)?;
	append_query(&mut resolved_path, path, "provider_search", false)?;
	append_query(&mut resolved_path, path, "provider_status", false)?;
	append_query(&mut resolved_path, path, "search", false)?;
	append_query(&mut resolved_path, path, "sort_by", false)?;
	append_query(&mut resolved_path, path, "sort_order", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	append_query(&mut resolved_path, path, "supported_parameters", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listMyJoinRequests<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/invites/requests");
	append_query(&mut resolved_path, path, "status", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listOAuthClients<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/oauth-clients");
	client.request("GET", &resolved_path, body)
}

pub fn listObservabilityDestinations<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/observability/destinations");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listOrganisations<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/organisations");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listPresetLabels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/presets/{}/labels", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn listPresets<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/presets");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "visibility", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listPresetTestRuns<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/preset-test-runs");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "preset_id", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listPresetVersions<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/presets/{}/versions", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn listPricingModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/pricing/models");
	client.request("GET", &resolved_path, body)
}

pub fn listPrivateModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/private-models");
	client.request("GET", &resolved_path, body)
}

pub fn listProviderCredentials<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/byok");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "provider", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listProviders<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/providers");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listRateLimitAssignments<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/rate-limits/assignments");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "policy_id", false)?;
	append_query(&mut resolved_path, path, "target_type", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listRateLimitPolicies<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/rate-limits/policies");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listRerankModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/rerank/models");
	append_query(&mut resolved_path, path, "params", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listSpeechModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/audio/speech/models");
	append_query(&mut resolved_path, path, "params", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listSpendBlocks<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/spend-blocks");
	append_query(&mut resolved_path, path, "include_lifted", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listSpendRuleHistory<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = format!("/spend-rules/{}/history", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listSpendRules<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/spend-rules");
	client.request("GET", &resolved_path, body)
}

pub fn listSuccessorReplacements<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/routing/successor/replacements");
	client.request("GET", &resolved_path, body)
}

pub fn listTeamModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/models/me");
	append_query(&mut resolved_path, path, "availability", false)?;
	append_query(&mut resolved_path, path, "capability_status", false)?;
	append_query(&mut resolved_path, path, "endpoints", false)?;
	append_query(&mut resolved_path, path, "feed", false)?;
	append_query(&mut resolved_path, path, "format", false)?;
	append_query(&mut resolved_path, path, "input_types", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "model_routing_status", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "organisation", false)?;
	append_query(&mut resolved_path, path, "output_types", false)?;
	append_query(&mut resolved_path, path, "params", false)?;
	append_query(&mut resolved_path, path, "provider", false)?;
	append_query(&mut resolved_path, path, "provider_availability_reason", false)?;
	append_query(&mut resolved_path, path, "provider_availability_status", false)?;
	append_query(&mut resolved_path, path, "provider_routing_status", false)?;
	append_query(&mut resolved_path, path, "provider_status", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listTranscriptionModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/audio/transcriptions/models");
	append_query(&mut resolved_path, path, "params", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listVideoModels<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/videos/models");
	append_query(&mut resolved_path, path, "params", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listVideoModelsAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/video/generations/models");
	client.request("GET", &resolved_path, body)
}

pub fn listVideos<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/videos");
	append_query(&mut resolved_path, path, "after", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "order", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listVideosAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/video/generations");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listWebhookEndpoints<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/webhook-endpoints");
	append_query(&mut resolved_path, path, "include_deleted", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listWorkloadIdentityPolicies<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/workload-identity/policies");
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceApps<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/apps");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceAuditEvents<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/audit-events");
	append_query(&mut resolved_path, path, "action", false)?;
	append_query(&mut resolved_path, path, "cursor", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "target_type", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceBudgets<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/budgets");
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceDepartments<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/identity/departments");
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceGroupMappings<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/identity/group-mappings");
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceInvites<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = format!("/workspaces/{}/invites", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceJoinRequests<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = format!("/workspaces/{}/join-requests", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	append_query(&mut resolved_path, path, "status", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceMembers<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = format!("/workspaces/{}/members", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceNotificationDestinations<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/notifications/destinations");
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceNotificationRoutes<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/notifications/routes");
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaces<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/workspaces");
	append_query(&mut resolved_path, path, "limit", false)?;
	append_query(&mut resolved_path, path, "offset", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn listWorkspaceScimAuditEvents<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/identity/scim/audit");
	append_query(&mut resolved_path, path, "before", false)?;
	append_query(&mut resolved_path, path, "limit", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn makeDecision<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/decisions");
	client.request("POST", &resolved_path, body)
}

pub fn mergeWorkspaceApp<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/apps/{}/merge", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn previewSpendRule<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/spend-rules/{}/preview", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn publishPresetVersion<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/presets/{}/versions", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn raiseRateLimitTier<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/rate-limits/tier/raise");
	client.request("POST", &resolved_path, body)
}

pub fn reduceAuthorizedAppScopes<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/me/authorized-apps/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn regenerateOAuthClientSecret<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/oauth-clients/{}/regenerate-secret", path_segment(path.get("client_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn rejectWorkspaceJoinRequest<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workspaces/{}/join-requests/{}/reject", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?, path_segment(path.get("request_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn removeGuardrailKeys<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/guardrails/{}/keys/remove", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn removeGuardrailMembers<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/guardrails/{}/members/remove", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn removeSuccessorReplacement<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/routing/successor/replacements");
	append_query(&mut resolved_path, path, "model", true)?;
	client.request("DELETE", &resolved_path, body)
}

pub fn removeWorkspaceMembers<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workspaces/{}/members/remove", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn reorderProviderCredentials<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/byok/reorder");
	client.request("POST", &resolved_path, body)
}

pub fn replaceDynamicRouteKeys<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/routing/dynamic-routes/{}/keys", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PUT", &resolved_path, body)
}

pub fn replaceGuardrailKeys<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/guardrails/{}/keys", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PUT", &resolved_path, body)
}

pub fn reportLeakedKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/security/report-leaked-key");
	client.request("POST", &resolved_path, body)
}

pub fn retrieveBatch<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/batches/{}", path_segment(path.get("batch_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn retrieveBatchAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/batch/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn retrieveBatchFile<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/batches/files/{}", path_segment(path.get("file_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn retrieveBatchFileAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/batch/files/{}", path_segment(path.get("file_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn retrieveBatchFileContent<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/batches/files/{}/content", path_segment(path.get("file_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn retrieveBatchFileContentAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/batch/files/{}/content", path_segment(path.get("file_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn retrieveBatchResults<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/batches/{}/results", path_segment(path.get("batch_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn retrieveBatchResultsAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/batch/{}/results", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn retrieveFile<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/files/{}", path_segment(path.get("file_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn retrieveFileContent<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/files/{}/content", path_segment(path.get("file_id").map(String::as_str).unwrap_or_default())?);
	client.request("GET", &resolved_path, body)
}

pub fn revokeAuthorizedApp<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/me/authorized-apps/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn revokeWorkspaceScimToken<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/identity/scim/tokens/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("DELETE", &resolved_path, body)
}

pub fn rotateApiKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/keys/{}/rotate", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn rotateWebhookEndpointSecret<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/webhook-endpoints/{}/rotate-secret", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn rotateWorkspaceNotificationDestinationSecret<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/notifications/destinations/{}/rotate-secret", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn saveSuccessorReplacement<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/routing/successor/replacements");
	client.request("PUT", &resolved_path, body)
}

pub fn sendLiveFunctionCallOutput<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/live/sessions/{}/function_call_output", path_segment(path.get("session_id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn sendObservabilityDestinationSample<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/observability/destinations/{}/sample", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn setPresetLabel<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/presets/{}/labels/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?, path_segment(path.get("label").map(String::as_str).unwrap_or_default())?);
	client.request("PUT", &resolved_path, body)
}

pub fn setWorkspaceDepartmentMember<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/identity/departments/{}/members/{}", path_segment(path.get("departmentId").map(String::as_str).unwrap_or_default())?, path_segment(path.get("userId").map(String::as_str).unwrap_or_default())?);
	client.request("PUT", &resolved_path, body)
}

pub fn summarizeGatewayFeedback<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/feedback/summary");
	append_query(&mut resolved_path, path, "group_by", false)?;
	append_query(&mut resolved_path, path, "metadata_key", false)?;
	append_query(&mut resolved_path, path, "preset_id", false)?;
	append_query(&mut resolved_path, path, "since", false)?;
	append_query(&mut resolved_path, path, "test_run_id", false)?;
	append_query(&mut resolved_path, path, "until", false)?;
	client.request("GET", &resolved_path, body)
}

pub fn testClassifier<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/classifiers/test");
	client.request("POST", &resolved_path, body)
}

pub fn testObservabilityDestination<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/observability/destinations/{}/test", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn testObservabilityDestinationConfig<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/observability/destinations/test");
	client.request("POST", &resolved_path, body)
}

pub fn testSpendRule<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/spend-rules/{}/test", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn testWebhookEndpoint<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/webhook-endpoints/{}/test", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn testWorkspaceNotificationDestination<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/notifications/destinations/{}/test", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("POST", &resolved_path, body)
}

pub fn testWorkspaceNotificationDestinationConfig<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/notifications/destinations/test");
	client.request("POST", &resolved_path, body)
}

pub fn updateApiKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/keys/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateAutoRoutingSettings<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/routing/auto");
	client.request("PATCH", &resolved_path, body)
}

pub fn updateClassifier<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/classifiers/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateDataContributionClassifier<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/data-contribution/classifiers/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateDataContributionConsent<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/data-contribution/consent");
	client.request("PATCH", &resolved_path, body)
}

pub fn updateDepartmentBudget<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/department-budgets/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateDynamicRoute<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/routing/dynamic-routes/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateGuardrail<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/guardrails/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateManagementKey<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/management-keys/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateMyProfile<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/me/profile");
	client.request("PATCH", &resolved_path, body)
}

pub fn updateOAuthClient<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/oauth-clients/{}", path_segment(path.get("client_id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateObservabilityDestination<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/observability/destinations/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateObservabilityLoggingPolicy<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/observability/logging-policy");
	client.request("PATCH", &resolved_path, body)
}

pub fn updatePreset<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/presets/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updatePresetPublisher<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/presets/publisher");
	client.request("PUT", &resolved_path, body)
}

pub fn updatePresetTestRun<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/preset-test-runs/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updatePrivateModel<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/private-models/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateProviderCredential<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/byok/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateRateLimitAssignment<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/rate-limits/assignments/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateRateLimitPolicy<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/rate-limits/policies/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateSpendRule<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/spend-rules/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWebhookEndpoint<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/webhook-endpoints/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWorkloadIdentityPolicy<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workload-identity/policies/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWorkspace<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workspaces/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWorkspaceApp<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/apps/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWorkspaceBudget<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/budgets/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWorkspaceDepartment<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/identity/departments/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWorkspaceDirectoryMember<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/identity/directory/members/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PUT", &resolved_path, body)
}

pub fn updateWorkspaceGroupMapping<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/identity/group-mappings/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWorkspaceMemberRole<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/workspaces/{}/members/{}", path_segment(path.get("id").map(String::as_str).unwrap_or_default())?, path_segment(path.get("user_id").map(String::as_str).unwrap_or_default())?);
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWorkspaceNotificationRoute<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = format!("/notifications/routes/{}", path_segment(path.get("eventKind").map(String::as_str).unwrap_or_default())?);
	client.request("PUT", &resolved_path, body)
}

pub fn updateWorkspaceNotificationSettings<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/notifications/settings");
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWorkspaceScim<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/identity/scim");
	client.request("PUT", &resolved_path, body)
}

pub fn updateWorkspaceSettings<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/settings");
	client.request("PATCH", &resolved_path, body)
}

pub fn updateWorkspaceSso<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let resolved_path = String::from("/identity/sso");
	client.request("PUT", &resolved_path, body)
}

pub fn uploadBatchFile<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/batches/files");
	append_query(&mut resolved_path, path, "model", false)?;
	append_query(&mut resolved_path, path, "provider", false)?;
	client.request("POST", &resolved_path, body)
}

pub fn uploadBatchFileAlias<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/batch/files");
	append_query(&mut resolved_path, path, "model", false)?;
	append_query(&mut resolved_path, path, "provider", false)?;
	client.request("POST", &resolved_path, body)
}

pub fn uploadFile<T: Transport>(client: &Client<T>, path: &HashMap<String, String>, body: Option<&str>) -> Result<Response, String> {
	let mut resolved_path = String::from("/files");
	append_query(&mut resolved_path, path, "model", false)?;
	append_query(&mut resolved_path, path, "provider", false)?;
	client.request("POST", &resolved_path, body)
}
