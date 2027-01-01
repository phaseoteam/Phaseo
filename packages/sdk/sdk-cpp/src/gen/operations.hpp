#pragma once
#include <map>
#include <string>
#include <stdexcept>
#include "client.hpp"

namespace phaseo::gen {
inline std::string encode_component(const std::string& value) {
	const char* hex = "0123456789ABCDEF";
	std::string encoded;
	for (unsigned char c : value) {
		if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || c == '.' || c == '~') encoded += c;
		else { encoded += '%'; encoded += hex[c >> 4]; encoded += hex[c & 15]; }
	}
	return encoded;
}

inline std::string path_segment(const std::string& value) {
	if (value == "." || value == "..") throw std::invalid_argument("Dot segments are not valid path parameters");
	return encode_component(value);
}

inline void append_query(std::string& url, const std::map<std::string, std::string>& params, const std::string& name, bool required) {
	const auto it = params.find(name);
	if (required && (it == params.end() || it->second.empty())) {
		throw std::invalid_argument("Missing required query parameter: " + name);
	}
	if (it != params.end()) {
		url += url.find('?') == std::string::npos ? '?' : '&';
		url += encode_component(name) + "=" + encode_component(it->second);
	}
}
inline Response AcceptWorkspaceInvite(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/invites/accept";
	return client.request("POST", resolved_path, body);
}

inline Response AddGuardrailKeys(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/keys/add";
	return client.request("POST", resolved_path, body);
}

inline Response AddGuardrailMembers(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/members/add";
	return client.request("POST", resolved_path, body);
}

inline Response AddWorkspaceMembers(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/members/add";
	return client.request("POST", resolved_path, body);
}

inline Response ApplyPresetUpstreamVersion(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/upstream";
	return client.request("POST", resolved_path, body);
}

inline Response ApproveWorkspaceJoinRequest(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/join-requests/" + path_segment(path.count("request_id") ? path.at("request_id") : std::string{}) + "/approve";
	return client.request("POST", resolved_path, body);
}

inline Response CalculatePricing(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/pricing/calculate";
	return client.request("POST", resolved_path, body);
}

inline Response CancelBatch(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batches/" + path_segment(path.count("batch_id") ? path.at("batch_id") : std::string{}) + "/cancel";
	return client.request("POST", resolved_path, body);
}

inline Response CancelBatchAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batch/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/cancel";
	return client.request("POST", resolved_path, body);
}

inline Response CancelResponse(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/responses/" + path_segment(path.count("response_id") ? path.at("response_id") : std::string{}) + "/cancel";
	return client.request("POST", resolved_path, body);
}

inline Response CancelVideo(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/videos/" + path_segment(path.count("video_id") ? path.at("video_id") : std::string{}) + "/cancel";
	return client.request("POST", resolved_path, body);
}

inline Response CancelVideoAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/video/generations/" + path_segment(path.count("video_id") ? path.at("video_id") : std::string{}) + "/cancel";
	return client.request("POST", resolved_path, body);
}

inline Response CloseLiveSession(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/live/sessions/" + path_segment(path.count("session_id") ? path.at("session_id") : std::string{}) + "/close";
	return client.request("POST", resolved_path, body);
}

inline Response CreateAnthropicMessage(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/messages";
	return client.request("POST", resolved_path, body);
}

inline Response CreateApiKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/keys";
	return client.request("POST", resolved_path, body);
}

inline Response CreateBatch(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batches";
	return client.request("POST", resolved_path, body);
}

inline Response CreateBatchAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batch";
	return client.request("POST", resolved_path, body);
}

inline Response CreateChatCompletion(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/chat/completions";
	return client.request("POST", resolved_path, body);
}

inline Response CreateClassifier(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/classifiers";
	return client.request("POST", resolved_path, body);
}

inline Response CreateCreditTopup(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/credits/topups";
	return client.request("POST", resolved_path, body);
}

inline Response CreateDataContributionClassifier(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/data-contribution/classifiers";
	return client.request("POST", resolved_path, body);
}

inline Response CreateDepartmentBudget(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/department-budgets";
	return client.request("POST", resolved_path, body);
}

inline Response CreateDynamicRoute(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/routing/dynamic-routes";
	return client.request("POST", resolved_path, body);
}

inline Response CreateEmbedding(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/embeddings";
	return client.request("POST", resolved_path, body);
}

inline Response CreateExtraction(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/extractions";
	return client.request("POST", resolved_path, body);
}

inline Response CreateGatewayFeedback(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/feedback";
	return client.request("POST", resolved_path, body);
}

inline Response CreateGatewayObservabilityEvent(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/events";
	return client.request("POST", resolved_path, body);
}

inline Response CreateGuardrail(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails";
	return client.request("POST", resolved_path, body);
}

inline Response CreateImage(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/images/generations";
	return client.request("POST", resolved_path, body);
}

inline Response CreateImageEdit(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/images/edits";
	return client.request("POST", resolved_path, body);
}

inline Response CreateLiveSession(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/live/sessions";
	return client.request("POST", resolved_path, body);
}

inline Response CreateManagementKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/management-keys";
	return client.request("POST", resolved_path, body);
}

inline Response CreateModeration(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/moderations";
	return client.request("POST", resolved_path, body);
}

inline Response CreateOAuthClient(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/oauth-clients";
	return client.request("POST", resolved_path, body);
}

inline Response CreateObservabilityDestination(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/observability/destinations";
	return client.request("POST", resolved_path, body);
}

inline Response CreateOcr(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/ocr";
	return client.request("POST", resolved_path, body);
}

inline Response CreateParse(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/parse";
	return client.request("POST", resolved_path, body);
}

inline Response CreatePreset(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets";
	return client.request("POST", resolved_path, body);
}

inline Response CreatePresetTestRun(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/preset-test-runs";
	return client.request("POST", resolved_path, body);
}

inline Response CreatePrivateModel(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/private-models";
	return client.request("POST", resolved_path, body);
}

inline Response CreateProviderCredential(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/byok";
	return client.request("POST", resolved_path, body);
}

inline Response CreateRateLimitAssignment(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rate-limits/assignments";
	return client.request("POST", resolved_path, body);
}

inline Response CreateRateLimitPolicy(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rate-limits/policies";
	return client.request("POST", resolved_path, body);
}

inline Response CreateRealtimeSession(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/audio/realtime/sessions";
	return client.request("POST", resolved_path, body);
}

inline Response CreateRerank(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rerank";
	return client.request("POST", resolved_path, body);
}

inline Response CreateResponse(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/responses";
	return client.request("POST", resolved_path, body);
}

inline Response CreateSpeech(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/audio/speech";
	return client.request("POST", resolved_path, body);
}

inline Response CreateSpendRule(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/spend-rules";
	return client.request("POST", resolved_path, body);
}

inline Response CreateThreeD(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/3d";
	return client.request("POST", resolved_path, body);
}

inline Response CreateTranscription(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/audio/transcriptions";
	return client.request("POST", resolved_path, body);
}

inline Response CreateTranslation(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/audio/translations";
	return client.request("POST", resolved_path, body);
}

inline Response CreateVideo(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/videos";
	return client.request("POST", resolved_path, body);
}

inline Response CreateVideoAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/video/generations";
	return client.request("POST", resolved_path, body);
}

inline Response CreateVideoDownloadUrl(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/videos/" + path_segment(path.count("video_id") ? path.at("video_id") : std::string{}) + "/download_url";
	return client.request("POST", resolved_path, body);
}

inline Response CreateVideoDownloadUrlAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/video/generations/" + path_segment(path.count("video_id") ? path.at("video_id") : std::string{}) + "/download_url";
	return client.request("POST", resolved_path, body);
}

inline Response CreateWebhookEndpoint(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/webhook-endpoints";
	return client.request("POST", resolved_path, body);
}

inline Response CreateWorkloadIdentityPolicy(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workload-identity/policies";
	return client.request("POST", resolved_path, body);
}

inline Response CreateWorkspace(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces";
	return client.request("POST", resolved_path, body);
}

inline Response CreateWorkspaceBudget(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/budgets";
	return client.request("POST", resolved_path, body);
}

inline Response CreateWorkspaceDepartment(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/departments";
	return client.request("POST", resolved_path, body);
}

inline Response CreateWorkspaceGroupMapping(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/group-mappings";
	return client.request("POST", resolved_path, body);
}

inline Response CreateWorkspaceInvite(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/invites";
	return client.request("POST", resolved_path, body);
}

inline Response CreateWorkspaceNotificationDestination(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/notifications/destinations";
	return client.request("POST", resolved_path, body);
}

inline Response CreateWorkspaceScimToken(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/scim/tokens";
	return client.request("POST", resolved_path, body);
}

inline Response DeleteApiKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/keys/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteClassifier(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/classifiers/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteDataContributionClassifier(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/data-contribution/classifiers/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteDepartmentBudget(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/department-budgets/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteDynamicRoute(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/routing/dynamic-routes/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	append_query(resolved_path, path, "confirm_name", false);
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteGuardrail(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteManagementKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/management-keys/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteOAuthClient(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/oauth-clients/" + path_segment(path.count("client_id") ? path.at("client_id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteObservabilityDestination(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/observability/destinations/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeletePreset(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/presets/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	append_query(resolved_path, path, "confirm_name", false);
	return client.request("DELETE", resolved_path, body);
}

inline Response DeletePresetLabel(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/labels/" + path_segment(path.count("label") ? path.at("label") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeletePrivateModel(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/private-models/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteProviderCredential(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/byok/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteRateLimitAssignment(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rate-limits/assignments/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteRateLimitPolicy(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rate-limits/policies/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteSpendRule(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/spend-rules/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteUserDataFile(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/files/" + path_segment(path.count("file_id") ? path.at("file_id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteVideo(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/videos/" + path_segment(path.count("video_id") ? path.at("video_id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteVideoAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/video/generations/" + path_segment(path.count("video_id") ? path.at("video_id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteWebhookEndpoint(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/webhook-endpoints/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteWorkloadIdentityPolicy(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workload-identity/policies/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteWorkspace(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteWorkspaceBudget(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/budgets/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteWorkspaceDepartment(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/departments/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteWorkspaceDepartmentMember(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/departments/" + path_segment(path.count("departmentId") ? path.at("departmentId") : std::string{}) + "/members/" + path_segment(path.count("userId") ? path.at("userId") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteWorkspaceGroupMapping(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/group-mappings/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteWorkspaceInvite(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/invites/" + path_segment(path.count("invite_id") ? path.at("invite_id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeleteWorkspaceNotificationDestination(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/notifications/destinations/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response DeployDynamicRouteVersion(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/routing/dynamic-routes/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/versions/" + path_segment(path.count("version") ? path.at("version") : std::string{}) + "/deploy";
	return client.request("POST", resolved_path, body);
}

inline Response ExportAnalyticsCsv(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/analytics/export";
	append_query(resolved_path, path, "byok", false);
	append_query(resolved_path, path, "date", false);
	append_query(resolved_path, path, "end_user_id", false);
	append_query(resolved_path, path, "endpoint", false);
	append_query(resolved_path, path, "key_id", false);
	append_query(resolved_path, path, "label_key", false);
	append_query(resolved_path, path, "label_value", false);
	append_query(resolved_path, path, "model", false);
	append_query(resolved_path, path, "provider", false);
	append_query(resolved_path, path, "success", false);
	return client.request("GET", resolved_path, body);
}

inline Response FinalizeRealtimeSession(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/audio/realtime/sessions/" + path_segment(path.count("session_id") ? path.at("session_id") : std::string{}) + "/finalize";
	return client.request("POST", resolved_path, body);
}

inline Response ForkPreset(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/fork";
	return client.request("POST", resolved_path, body);
}

inline Response GenerateMusic(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/music/generate";
	return client.request("POST", resolved_path, body);
}

inline Response GenerateMusicAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/music/generations";
	return client.request("POST", resolved_path, body);
}

inline Response GetActivity(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/activity";
	append_query(resolved_path, path, "days", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "workspace_id", false);
	return client.request("GET", resolved_path, body);
}

inline Response GetActivityAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/analytics";
	append_query(resolved_path, path, "byok", false);
	append_query(resolved_path, path, "date", false);
	append_query(resolved_path, path, "end_user_id", false);
	append_query(resolved_path, path, "endpoint", false);
	append_query(resolved_path, path, "key_id", false);
	append_query(resolved_path, path, "label_key", false);
	append_query(resolved_path, path, "label_value", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "model", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "provider", false);
	append_query(resolved_path, path, "success", false);
	return client.request("GET", resolved_path, body);
}

inline Response GetApiKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/keys/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetAutoRoutingSettings(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/routing/auto";
	return client.request("GET", resolved_path, body);
}

inline Response GetClassifier(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/classifiers/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetCredits(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/credits";
	append_query(resolved_path, path, "workspace_id", false);
	return client.request("GET", resolved_path, body);
}

inline Response GetCreditTopup(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/credits/topups/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetCurrentApiKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/key";
	return client.request("GET", resolved_path, body);
}

inline Response GetDataContributionSettings(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/data-contribution";
	return client.request("GET", resolved_path, body);
}

inline Response GetDepartmentBudget(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/department-budgets/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetDynamicRoute(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/routing/dynamic-routes/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetGatewayRequestLog(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/logs/" + path_segment(path.count("requestId") ? path.at("requestId") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetGeneration(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/generations";
	append_query(resolved_path, path, "id", true);
	return client.request("GET", resolved_path, body);
}

inline Response GetGuardrail(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetHealth(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/health";
	return client.request("GET", resolved_path, body);
}

inline Response GetLiveSession(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/live/sessions/" + path_segment(path.count("session_id") ? path.at("session_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetManagementKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/management-keys/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetMe(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/me";
	return client.request("GET", resolved_path, body);
}

inline Response GetMusicGeneration(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/music/generate/" + path_segment(path.count("music_id") ? path.at("music_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetMusicGenerationAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/music/generations/" + path_segment(path.count("music_id") ? path.at("music_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetMyProfile(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/me/profile";
	return client.request("GET", resolved_path, body);
}

inline Response GetOAuthClient(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/oauth-clients/" + path_segment(path.count("client_id") ? path.at("client_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetObservabilityDestination(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/observability/destinations/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetObservabilityLoggingPolicy(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/observability/logging-policy";
	return client.request("GET", resolved_path, body);
}

inline Response GetPreset(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetPresetPublisher(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/publisher";
	return client.request("GET", resolved_path, body);
}

inline Response GetPresetTestRun(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/preset-test-runs/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetPrivateModel(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/private-models/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetProviderCredential(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/byok/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetProviderDerankStatus(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/health/providers/" + path_segment(path.count("provider_id") ? path.at("provider_id") : std::string{}) + "/derank";
	append_query(resolved_path, path, "fetch_limit", false);
	append_query(resolved_path, path, "max_pairs", false);
	append_query(resolved_path, path, "window_hours", false);
	return client.request("GET", resolved_path, body);
}

inline Response GetRateLimitAssignment(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rate-limits/assignments/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetRateLimitPolicy(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rate-limits/policies/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetRateLimitTier(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rate-limits/tier";
	return client.request("GET", resolved_path, body);
}

inline Response GetResponse(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/responses/" + path_segment(path.count("response_id") ? path.at("response_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetSpendRule(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/spend-rules/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetThreeDContent(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/3d/" + path_segment(path.count("job_id") ? path.at("job_id") : std::string{}) + "/content";
	return client.request("GET", resolved_path, body);
}

inline Response GetThreeDJob(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/3d/" + path_segment(path.count("job_id") ? path.at("job_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetTranscriptionModel(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/audio/transcriptions/models/" + path_segment(path.count("author") ? path.at("author") : std::string{}) + "/" + path_segment(path.count("slug") ? path.at("slug") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetVideo(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/videos/" + path_segment(path.count("video_id") ? path.at("video_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetVideoAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/video/generations/" + path_segment(path.count("video_id") ? path.at("video_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetVideoContent(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/videos/" + path_segment(path.count("video_id") ? path.at("video_id") : std::string{}) + "/content";
	return client.request("GET", resolved_path, body);
}

inline Response GetVideoContentAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/video/generations/" + path_segment(path.count("video_id") ? path.at("video_id") : std::string{}) + "/content";
	return client.request("GET", resolved_path, body);
}

inline Response GetWebhookEndpoint(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/webhook-endpoints/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetWorkloadIdentityPolicy(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workload-identity/policies/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetWorkspace(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetWorkspaceBudget(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/budgets/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response GetWorkspaceDirectory(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/directory";
	return client.request("GET", resolved_path, body);
}

inline Response GetWorkspaceNotificationSettings(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/notifications/settings";
	return client.request("GET", resolved_path, body);
}

inline Response GetWorkspaceScim(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/scim";
	return client.request("GET", resolved_path, body);
}

inline Response GetWorkspaceSettings(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/settings";
	return client.request("GET", resolved_path, body);
}

inline Response GetWorkspaceSso(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/sso";
	return client.request("GET", resolved_path, body);
}

inline Response InvalidateApiKeyCache(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/keys/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/invalidate";
	return client.request("POST", resolved_path, body);
}

inline Response LiftSpendBlock(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/spend-blocks/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/lift";
	return client.request("POST", resolved_path, body);
}

inline Response ListApiKeys(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/keys";
	append_query(resolved_path, path, "include_disabled", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "workspace_id", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListAuthorizedApps(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/me/authorized-apps";
	return client.request("GET", resolved_path, body);
}

inline Response ListBatchCapabilities(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batches/capabilities";
	return client.request("GET", resolved_path, body);
}

inline Response ListBatchCapabilitiesAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batch/capabilities";
	return client.request("GET", resolved_path, body);
}

inline Response ListBatches(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/batches";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "status", false);
	append_query(resolved_path, path, "statuses", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListBatchesAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/batch";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "status", false);
	append_query(resolved_path, path, "statuses", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListBatchFiles(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batches/files";
	return client.request("GET", resolved_path, body);
}

inline Response ListBatchFilesAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batch/files";
	return client.request("GET", resolved_path, body);
}

inline Response ListBatchModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/batches/models";
	append_query(resolved_path, path, "params", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListBatchModelsAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batch/models";
	return client.request("GET", resolved_path, body);
}

inline Response ListBatchRequests(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/batches/" + path_segment(path.count("batch_id") ? path.at("batch_id") : std::string{}) + "/requests";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "status", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListBatchRequestsAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/batch/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/requests";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "status", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListClassifiers(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/classifiers";
	return client.request("GET", resolved_path, body);
}

inline Response ListDataModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/data/models";
	append_query(resolved_path, path, "feed", false);
	append_query(resolved_path, path, "format", false);
	append_query(resolved_path, path, "id", false);
	append_query(resolved_path, path, "include_hidden", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "model_id", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "organisation", false);
	append_query(resolved_path, path, "status", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListDepartmentBudgets(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/department-budgets";
	append_query(resolved_path, path, "department_id", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListDynamicRoutes(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/routing/dynamic-routes";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListEmbeddingModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/embeddings/models";
	append_query(resolved_path, path, "params", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListEndpoints(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/endpoints";
	return client.request("GET", resolved_path, body);
}

inline Response ListFiles(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/files";
	return client.request("GET", resolved_path, body);
}

inline Response ListGatewayFeedback(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/feedback";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "preset_id", false);
	append_query(resolved_path, path, "rating", false);
	append_query(resolved_path, path, "request_id", false);
	append_query(resolved_path, path, "session_id", false);
	append_query(resolved_path, path, "since", false);
	append_query(resolved_path, path, "test_run_id", false);
	append_query(resolved_path, path, "until", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListGatewayObservabilityEvents(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/events";
	append_query(resolved_path, path, "category", false);
	append_query(resolved_path, path, "event", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "preset_id", false);
	append_query(resolved_path, path, "request_id", false);
	append_query(resolved_path, path, "session_id", false);
	append_query(resolved_path, path, "test_run_id", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListGatewayRequestLogs(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/logs";
	append_query(resolved_path, path, "endpoint", false);
	append_query(resolved_path, path, "error_code", false);
	append_query(resolved_path, path, "from", false);
	append_query(resolved_path, path, "key_id", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "model", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "provider", false);
	append_query(resolved_path, path, "request_id", false);
	append_query(resolved_path, path, "session_id", false);
	append_query(resolved_path, path, "since", false);
	append_query(resolved_path, path, "status", false);
	append_query(resolved_path, path, "to", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListGuardrailKeys(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/keys";
	return client.request("GET", resolved_path, body);
}

inline Response ListGuardrailMembers(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/members";
	return client.request("GET", resolved_path, body);
}

inline Response ListGuardrails(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/guardrails";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListImageModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/images/models";
	append_query(resolved_path, path, "params", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListManagementKeys(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/management-keys";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListModelEndpoints(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/models/" + path_segment(path.count("author") ? path.at("author") : std::string{}) + "/" + path_segment(path.count("slug") ? path.at("slug") : std::string{}) + "/endpoints";
	append_query(resolved_path, path, "availability", false);
	append_query(resolved_path, path, "capability_status", false);
	append_query(resolved_path, path, "model_routing_status", false);
	append_query(resolved_path, path, "provider", false);
	append_query(resolved_path, path, "provider_availability_reason", false);
	append_query(resolved_path, path, "provider_availability_status", false);
	append_query(resolved_path, path, "provider_routing_status", false);
	append_query(resolved_path, path, "provider_status", false);
	append_query(resolved_path, path, "status", false);
	append_query(resolved_path, path, "supported_parameters", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/models";
	append_query(resolved_path, path, "availability", false);
	append_query(resolved_path, path, "capability_status", false);
	append_query(resolved_path, path, "endpoints", false);
	append_query(resolved_path, path, "feed", false);
	append_query(resolved_path, path, "format", false);
	append_query(resolved_path, path, "gateway_available_only", false);
	append_query(resolved_path, path, "include", false);
	append_query(resolved_path, path, "input_modalities", false);
	append_query(resolved_path, path, "input_modality", false);
	append_query(resolved_path, path, "input_types", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "maximum_input_price_per_million", false);
	append_query(resolved_path, path, "minimum_context_tokens", false);
	append_query(resolved_path, path, "model_routing_status", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "organisation", false);
	append_query(resolved_path, path, "output_modalities", false);
	append_query(resolved_path, path, "output_types", false);
	append_query(resolved_path, path, "params", false);
	append_query(resolved_path, path, "provider", false);
	append_query(resolved_path, path, "provider_availability_reason", false);
	append_query(resolved_path, path, "provider_availability_status", false);
	append_query(resolved_path, path, "provider_routing_status", false);
	append_query(resolved_path, path, "provider_search", false);
	append_query(resolved_path, path, "provider_status", false);
	append_query(resolved_path, path, "search", false);
	append_query(resolved_path, path, "sort_by", false);
	append_query(resolved_path, path, "sort_order", false);
	append_query(resolved_path, path, "status", false);
	append_query(resolved_path, path, "supported_parameters", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListMyJoinRequests(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/invites/requests";
	append_query(resolved_path, path, "status", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListOAuthClients(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/oauth-clients";
	return client.request("GET", resolved_path, body);
}

inline Response ListObservabilityDestinations(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/observability/destinations";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListOrganisations(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/organisations";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListPresetLabels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/labels";
	return client.request("GET", resolved_path, body);
}

inline Response ListPresets(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/presets";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "visibility", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListPresetTestRuns(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/preset-test-runs";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "preset_id", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListPresetVersions(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/versions";
	return client.request("GET", resolved_path, body);
}

inline Response ListPricingModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/pricing/models";
	return client.request("GET", resolved_path, body);
}

inline Response ListPrivateModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/private-models";
	return client.request("GET", resolved_path, body);
}

inline Response ListProviderCredentials(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/byok";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "provider", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListProviders(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/providers";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListRateLimitAssignments(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/rate-limits/assignments";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "policy_id", false);
	append_query(resolved_path, path, "target_type", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListRateLimitPolicies(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/rate-limits/policies";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListRerankModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/rerank/models";
	append_query(resolved_path, path, "params", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListSpeechModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/audio/speech/models";
	append_query(resolved_path, path, "params", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListSpendBlocks(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/spend-blocks";
	append_query(resolved_path, path, "include_lifted", false);
	append_query(resolved_path, path, "limit", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListSpendRuleHistory(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/spend-rules/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/history";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListSpendRules(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/spend-rules";
	return client.request("GET", resolved_path, body);
}

inline Response ListSuccessorReplacements(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/routing/successor/replacements";
	return client.request("GET", resolved_path, body);
}

inline Response ListTeamModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/models/me";
	append_query(resolved_path, path, "availability", false);
	append_query(resolved_path, path, "capability_status", false);
	append_query(resolved_path, path, "endpoints", false);
	append_query(resolved_path, path, "feed", false);
	append_query(resolved_path, path, "format", false);
	append_query(resolved_path, path, "input_types", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "model_routing_status", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "organisation", false);
	append_query(resolved_path, path, "output_types", false);
	append_query(resolved_path, path, "params", false);
	append_query(resolved_path, path, "provider", false);
	append_query(resolved_path, path, "provider_availability_reason", false);
	append_query(resolved_path, path, "provider_availability_status", false);
	append_query(resolved_path, path, "provider_routing_status", false);
	append_query(resolved_path, path, "provider_status", false);
	append_query(resolved_path, path, "status", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListTranscriptionModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/audio/transcriptions/models";
	append_query(resolved_path, path, "params", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListVideoModels(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/videos/models";
	append_query(resolved_path, path, "params", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListVideoModelsAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/video/generations/models";
	return client.request("GET", resolved_path, body);
}

inline Response ListVideos(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/videos";
	append_query(resolved_path, path, "after", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "order", false);
	append_query(resolved_path, path, "status", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListVideosAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/video/generations";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "status", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListWebhookEndpoints(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/webhook-endpoints";
	append_query(resolved_path, path, "include_deleted", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkloadIdentityPolicies(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workload-identity/policies";
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceApps(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/apps";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceAuditEvents(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/audit-events";
	append_query(resolved_path, path, "action", false);
	append_query(resolved_path, path, "cursor", false);
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "target_type", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceBudgets(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/budgets";
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceDepartments(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/departments";
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceGroupMappings(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/group-mappings";
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceInvites(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/invites";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceJoinRequests(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/join-requests";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	append_query(resolved_path, path, "status", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceMembers(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/members";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceNotificationDestinations(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/notifications/destinations";
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceNotificationRoutes(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/notifications/routes";
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaces(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/workspaces";
	append_query(resolved_path, path, "limit", false);
	append_query(resolved_path, path, "offset", false);
	return client.request("GET", resolved_path, body);
}

inline Response ListWorkspaceScimAuditEvents(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/identity/scim/audit";
	append_query(resolved_path, path, "before", false);
	append_query(resolved_path, path, "limit", false);
	return client.request("GET", resolved_path, body);
}

inline Response MakeDecision(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/decisions";
	return client.request("POST", resolved_path, body);
}

inline Response MergeWorkspaceApp(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/apps/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/merge";
	return client.request("POST", resolved_path, body);
}

inline Response PreviewSpendRule(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/spend-rules/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/preview";
	return client.request("GET", resolved_path, body);
}

inline Response PublishPresetVersion(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/versions";
	return client.request("POST", resolved_path, body);
}

inline Response RaiseRateLimitTier(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rate-limits/tier/raise";
	return client.request("POST", resolved_path, body);
}

inline Response ReduceAuthorizedAppScopes(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/me/authorized-apps/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response RegenerateOAuthClientSecret(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/oauth-clients/" + path_segment(path.count("client_id") ? path.at("client_id") : std::string{}) + "/regenerate-secret";
	return client.request("POST", resolved_path, body);
}

inline Response RejectWorkspaceJoinRequest(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/join-requests/" + path_segment(path.count("request_id") ? path.at("request_id") : std::string{}) + "/reject";
	return client.request("POST", resolved_path, body);
}

inline Response RemoveGuardrailKeys(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/keys/remove";
	return client.request("POST", resolved_path, body);
}

inline Response RemoveGuardrailMembers(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/members/remove";
	return client.request("POST", resolved_path, body);
}

inline Response RemoveSuccessorReplacement(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/routing/successor/replacements";
	append_query(resolved_path, path, "model", true);
	return client.request("DELETE", resolved_path, body);
}

inline Response RemoveWorkspaceMembers(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/members/remove";
	return client.request("POST", resolved_path, body);
}

inline Response ReorderProviderCredentials(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/byok/reorder";
	return client.request("POST", resolved_path, body);
}

inline Response ReplaceDynamicRouteKeys(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/routing/dynamic-routes/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/keys";
	return client.request("PUT", resolved_path, body);
}

inline Response ReplaceGuardrailKeys(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/keys";
	return client.request("PUT", resolved_path, body);
}

inline Response ReportLeakedKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/security/report-leaked-key";
	return client.request("POST", resolved_path, body);
}

inline Response RetrieveBatch(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batches/" + path_segment(path.count("batch_id") ? path.at("batch_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response RetrieveBatchAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batch/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response RetrieveBatchFile(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batches/files/" + path_segment(path.count("file_id") ? path.at("file_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response RetrieveBatchFileAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batch/files/" + path_segment(path.count("file_id") ? path.at("file_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response RetrieveBatchFileContent(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batches/files/" + path_segment(path.count("file_id") ? path.at("file_id") : std::string{}) + "/content";
	return client.request("GET", resolved_path, body);
}

inline Response RetrieveBatchFileContentAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batch/files/" + path_segment(path.count("file_id") ? path.at("file_id") : std::string{}) + "/content";
	return client.request("GET", resolved_path, body);
}

inline Response RetrieveBatchResults(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batches/" + path_segment(path.count("batch_id") ? path.at("batch_id") : std::string{}) + "/results";
	return client.request("GET", resolved_path, body);
}

inline Response RetrieveBatchResultsAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/batch/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/results";
	return client.request("GET", resolved_path, body);
}

inline Response RetrieveFile(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/files/" + path_segment(path.count("file_id") ? path.at("file_id") : std::string{});
	return client.request("GET", resolved_path, body);
}

inline Response RetrieveFileContent(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/files/" + path_segment(path.count("file_id") ? path.at("file_id") : std::string{}) + "/content";
	return client.request("GET", resolved_path, body);
}

inline Response RevokeAuthorizedApp(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/me/authorized-apps/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response RevokeWorkspaceScimToken(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/scim/tokens/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("DELETE", resolved_path, body);
}

inline Response RotateApiKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/keys/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/rotate";
	return client.request("POST", resolved_path, body);
}

inline Response RotateWebhookEndpointSecret(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/webhook-endpoints/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/rotate-secret";
	return client.request("POST", resolved_path, body);
}

inline Response RotateWorkspaceNotificationDestinationSecret(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/notifications/destinations/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/rotate-secret";
	return client.request("POST", resolved_path, body);
}

inline Response SaveSuccessorReplacement(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/routing/successor/replacements";
	return client.request("PUT", resolved_path, body);
}

inline Response SendLiveFunctionCallOutput(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/live/sessions/" + path_segment(path.count("session_id") ? path.at("session_id") : std::string{}) + "/function_call_output";
	return client.request("POST", resolved_path, body);
}

inline Response SendObservabilityDestinationSample(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/observability/destinations/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/sample";
	return client.request("POST", resolved_path, body);
}

inline Response SetPresetLabel(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/labels/" + path_segment(path.count("label") ? path.at("label") : std::string{});
	return client.request("PUT", resolved_path, body);
}

inline Response SetWorkspaceDepartmentMember(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/departments/" + path_segment(path.count("departmentId") ? path.at("departmentId") : std::string{}) + "/members/" + path_segment(path.count("userId") ? path.at("userId") : std::string{});
	return client.request("PUT", resolved_path, body);
}

inline Response SummarizeGatewayFeedback(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/feedback/summary";
	append_query(resolved_path, path, "group_by", false);
	append_query(resolved_path, path, "metadata_key", false);
	append_query(resolved_path, path, "preset_id", false);
	append_query(resolved_path, path, "since", false);
	append_query(resolved_path, path, "test_run_id", false);
	append_query(resolved_path, path, "until", false);
	return client.request("GET", resolved_path, body);
}

inline Response TestClassifier(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/classifiers/test";
	return client.request("POST", resolved_path, body);
}

inline Response TestObservabilityDestination(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/observability/destinations/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/test";
	return client.request("POST", resolved_path, body);
}

inline Response TestObservabilityDestinationConfig(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/observability/destinations/test";
	return client.request("POST", resolved_path, body);
}

inline Response TestSpendRule(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/spend-rules/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/test";
	return client.request("POST", resolved_path, body);
}

inline Response TestWebhookEndpoint(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/webhook-endpoints/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/test";
	return client.request("POST", resolved_path, body);
}

inline Response TestWorkspaceNotificationDestination(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/notifications/destinations/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/test";
	return client.request("POST", resolved_path, body);
}

inline Response TestWorkspaceNotificationDestinationConfig(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/notifications/destinations/test";
	return client.request("POST", resolved_path, body);
}

inline Response UpdateApiKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/keys/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateAutoRoutingSettings(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/routing/auto";
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateClassifier(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/classifiers/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateDataContributionClassifier(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/data-contribution/classifiers/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateDataContributionConsent(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/data-contribution/consent";
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateDepartmentBudget(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/department-budgets/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateDynamicRoute(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/routing/dynamic-routes/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateGuardrail(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/guardrails/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateManagementKey(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/management-keys/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateMyProfile(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/me/profile";
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateOAuthClient(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/oauth-clients/" + path_segment(path.count("client_id") ? path.at("client_id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateObservabilityDestination(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/observability/destinations/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateObservabilityLoggingPolicy(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/observability/logging-policy";
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdatePreset(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdatePresetPublisher(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/presets/publisher";
	return client.request("PUT", resolved_path, body);
}

inline Response UpdatePresetTestRun(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/preset-test-runs/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdatePrivateModel(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/private-models/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateProviderCredential(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/byok/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateRateLimitAssignment(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rate-limits/assignments/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateRateLimitPolicy(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/rate-limits/policies/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateSpendRule(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/spend-rules/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWebhookEndpoint(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/webhook-endpoints/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWorkloadIdentityPolicy(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workload-identity/policies/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWorkspace(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWorkspaceApp(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/apps/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWorkspaceBudget(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/budgets/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWorkspaceDepartment(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/departments/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWorkspaceDirectoryMember(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/directory/members/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PUT", resolved_path, body);
}

inline Response UpdateWorkspaceGroupMapping(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/group-mappings/" + path_segment(path.count("id") ? path.at("id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWorkspaceMemberRole(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/workspaces/" + path_segment(path.count("id") ? path.at("id") : std::string{}) + "/members/" + path_segment(path.count("user_id") ? path.at("user_id") : std::string{});
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWorkspaceNotificationRoute(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/notifications/routes/" + path_segment(path.count("eventKind") ? path.at("eventKind") : std::string{});
	return client.request("PUT", resolved_path, body);
}

inline Response UpdateWorkspaceNotificationSettings(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/notifications/settings";
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWorkspaceScim(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/scim";
	return client.request("PUT", resolved_path, body);
}

inline Response UpdateWorkspaceSettings(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/settings";
	return client.request("PATCH", resolved_path, body);
}

inline Response UpdateWorkspaceSso(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	const std::string resolved_path = "/identity/sso";
	return client.request("PUT", resolved_path, body);
}

inline Response UploadBatchFile(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/batches/files";
	append_query(resolved_path, path, "model", false);
	append_query(resolved_path, path, "provider", false);
	return client.request("POST", resolved_path, body);
}

inline Response UploadBatchFileAlias(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/batch/files";
	append_query(resolved_path, path, "model", false);
	append_query(resolved_path, path, "provider", false);
	return client.request("POST", resolved_path, body);
}

inline Response UploadFile(Client& client, const std::map<std::string, std::string>& path = {}, const std::string& body = "") {
	std::string resolved_path = "/files";
	append_query(resolved_path, path, "model", false);
	append_query(resolved_path, path, "provider", false);
	return client.request("POST", resolved_path, body);
}

} // namespace phaseo::gen
