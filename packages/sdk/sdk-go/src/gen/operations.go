package gen

import "context"
import "net/url"
import "errors"

func AcceptWorkspaceInvite(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return AcceptWorkspaceInviteWithContext(context.Background(), client, path, query, headers, body)
}

func AcceptWorkspaceInviteWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/invites/accept"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func AddGuardrailKeys(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return AddGuardrailKeysWithContext(context.Background(), client, path, query, headers, body)
}

func AddGuardrailKeysWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/guardrails/" + url.PathEscape(path["id"]) + "/keys/add"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func AddGuardrailMembers(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return AddGuardrailMembersWithContext(context.Background(), client, path, query, headers, body)
}

func AddGuardrailMembersWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/guardrails/" + url.PathEscape(path["id"]) + "/members/add"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func AddWorkspaceMembers(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return AddWorkspaceMembersWithContext(context.Background(), client, path, query, headers, body)
}

func AddWorkspaceMembersWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"]) + "/members/add"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ApplyPresetUpstreamVersion(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ApplyPresetUpstreamVersionWithContext(context.Background(), client, path, query, headers, body)
}

func ApplyPresetUpstreamVersionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/presets/" + url.PathEscape(path["id"]) + "/upstream"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ApproveWorkspaceJoinRequest(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ApproveWorkspaceJoinRequestWithContext(context.Background(), client, path, query, headers, body)
}

func ApproveWorkspaceJoinRequestWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["request_id"] == "." || path["request_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"]) + "/join-requests/" + url.PathEscape(path["request_id"]) + "/approve"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CalculatePricing(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CalculatePricingWithContext(context.Background(), client, path, query, headers, body)
}

func CalculatePricingWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/pricing/calculate"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CancelBatch(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CancelBatchWithContext(context.Background(), client, path, query, headers, body)
}

func CancelBatchWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["batch_id"] == "." || path["batch_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batches/" + url.PathEscape(path["batch_id"]) + "/cancel"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CancelBatchAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CancelBatchAliasWithContext(context.Background(), client, path, query, headers, body)
}

func CancelBatchAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batch/" + url.PathEscape(path["id"]) + "/cancel"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CancelResponse(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CancelResponseWithContext(context.Background(), client, path, query, headers, body)
}

func CancelResponseWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["response_id"] == "." || path["response_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/responses/" + url.PathEscape(path["response_id"]) + "/cancel"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CancelVideo(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return CancelVideoWithContext(context.Background(), client, path, query, headers, body)
}

func CancelVideoWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	if path["video_id"] == "." || path["video_id"] == ".." { var zero interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/videos/" + url.PathEscape(path["video_id"]) + "/cancel"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero interface{}
		return zero, err
	}
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func CancelVideoAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return CancelVideoAliasWithContext(context.Background(), client, path, query, headers, body)
}

func CancelVideoAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	if path["video_id"] == "." || path["video_id"] == ".." { var zero interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/video/generations/" + url.PathEscape(path["video_id"]) + "/cancel"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero interface{}
		return zero, err
	}
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func CloseLiveSession(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CloseLiveSessionWithContext(context.Background(), client, path, query, headers, body)
}

func CloseLiveSessionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["session_id"] == "." || path["session_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/live/sessions/" + url.PathEscape(path["session_id"]) + "/close"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateAnthropicMessage(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateAnthropicMessageWithContext(context.Background(), client, path, query, headers, body)
}

func CreateAnthropicMessageWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/messages"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateApiKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateApiKeyWithContext(context.Background(), client, path, query, headers, body)
}

func CreateApiKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/keys"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateBatch(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateBatchWithContext(context.Background(), client, path, query, headers, body)
}

func CreateBatchWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/batches"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateBatchAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateBatchAliasWithContext(context.Background(), client, path, query, headers, body)
}

func CreateBatchAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/batch"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateChatCompletion(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateChatCompletionWithContext(context.Background(), client, path, query, headers, body)
}

func CreateChatCompletionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/chat/completions"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateClassifier(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateClassifierWithContext(context.Background(), client, path, query, headers, body)
}

func CreateClassifierWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/classifiers"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateCreditTopup(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateCreditTopupWithContext(context.Background(), client, path, query, headers, body)
}

func CreateCreditTopupWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/credits/topups"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateDataContributionClassifier(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateDataContributionClassifierWithContext(context.Background(), client, path, query, headers, body)
}

func CreateDataContributionClassifierWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/data-contribution/classifiers"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateDepartmentBudget(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateDepartmentBudgetWithContext(context.Background(), client, path, query, headers, body)
}

func CreateDepartmentBudgetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/department-budgets"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateDynamicRoute(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateDynamicRouteWithContext(context.Background(), client, path, query, headers, body)
}

func CreateDynamicRouteWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/routing/dynamic-routes"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateEmbedding(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateEmbeddingWithContext(context.Background(), client, path, query, headers, body)
}

func CreateEmbeddingWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/embeddings"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateExtraction(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateExtractionWithContext(context.Background(), client, path, query, headers, body)
}

func CreateExtractionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/extractions"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateGatewayFeedback(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateGatewayFeedbackWithContext(context.Background(), client, path, query, headers, body)
}

func CreateGatewayFeedbackWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/feedback"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateGatewayObservabilityEvent(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateGatewayObservabilityEventWithContext(context.Background(), client, path, query, headers, body)
}

func CreateGatewayObservabilityEventWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/events"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateGuardrail(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateGuardrailWithContext(context.Background(), client, path, query, headers, body)
}

func CreateGuardrailWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/guardrails"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateImage(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateImageWithContext(context.Background(), client, path, query, headers, body)
}

func CreateImageWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/images/generations"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateImageEdit(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateImageEditWithContext(context.Background(), client, path, query, headers, body)
}

func CreateImageEditWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/images/edits"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateLiveSession(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateLiveSessionWithContext(context.Background(), client, path, query, headers, body)
}

func CreateLiveSessionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/live/sessions"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateManagementKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateManagementKeyWithContext(context.Background(), client, path, query, headers, body)
}

func CreateManagementKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/management-keys"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateModeration(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateModerationWithContext(context.Background(), client, path, query, headers, body)
}

func CreateModerationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/moderations"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateOAuthClient(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateOAuthClientWithContext(context.Background(), client, path, query, headers, body)
}

func CreateOAuthClientWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/oauth-clients"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateObservabilityDestination(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateObservabilityDestinationWithContext(context.Background(), client, path, query, headers, body)
}

func CreateObservabilityDestinationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/observability/destinations"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateOcr(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateOcrWithContext(context.Background(), client, path, query, headers, body)
}

func CreateOcrWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/ocr"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateParse(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateParseWithContext(context.Background(), client, path, query, headers, body)
}

func CreateParseWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/parse"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreatePreset(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreatePresetWithContext(context.Background(), client, path, query, headers, body)
}

func CreatePresetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/presets"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreatePresetTestRun(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreatePresetTestRunWithContext(context.Background(), client, path, query, headers, body)
}

func CreatePresetTestRunWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/preset-test-runs"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreatePrivateModel(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreatePrivateModelWithContext(context.Background(), client, path, query, headers, body)
}

func CreatePrivateModelWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/private-models"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateProviderCredential(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateProviderCredentialWithContext(context.Background(), client, path, query, headers, body)
}

func CreateProviderCredentialWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/byok"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateRateLimitAssignment(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateRateLimitAssignmentWithContext(context.Background(), client, path, query, headers, body)
}

func CreateRateLimitAssignmentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/rate-limits/assignments"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateRateLimitPolicy(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateRateLimitPolicyWithContext(context.Background(), client, path, query, headers, body)
}

func CreateRateLimitPolicyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/rate-limits/policies"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateRealtimeSession(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateRealtimeSessionWithContext(context.Background(), client, path, query, headers, body)
}

func CreateRealtimeSessionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/audio/realtime/sessions"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateRerank(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateRerankWithContext(context.Background(), client, path, query, headers, body)
}

func CreateRerankWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/rerank"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateResponse(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateResponseWithContext(context.Background(), client, path, query, headers, body)
}

func CreateResponseWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/responses"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateSpeech(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return CreateSpeechWithContext(context.Background(), client, path, query, headers, body)
}

func CreateSpeechWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	resolvedPath := "/audio/speech"
	response, err := client.RequestWithOptions("POST", resolvedPath, query, body, &RequestOptions{Context: ctx, Headers: headers})
	if err != nil {
		var zero interface{}
		return zero, err
	}
	data := response.Body
	if !response.isJSON() { return data, nil }
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func CreateSpendRule(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateSpendRuleWithContext(context.Background(), client, path, query, headers, body)
}

func CreateSpendRuleWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/spend-rules"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateThreeD(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateThreeDWithContext(context.Background(), client, path, query, headers, body)
}

func CreateThreeDWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/3d"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateTranscription(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateTranscriptionWithContext(context.Background(), client, path, query, headers, body)
}

func CreateTranscriptionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/audio/transcriptions"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateTranslation(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateTranslationWithContext(context.Background(), client, path, query, headers, body)
}

func CreateTranslationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/audio/translations"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateVideo(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateVideoWithContext(context.Background(), client, path, query, headers, body)
}

func CreateVideoWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/videos"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateVideoAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateVideoAliasWithContext(context.Background(), client, path, query, headers, body)
}

func CreateVideoAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/video/generations"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateVideoDownloadUrl(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateVideoDownloadUrlWithContext(context.Background(), client, path, query, headers, body)
}

func CreateVideoDownloadUrlWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["video_id"] == "." || path["video_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/videos/" + url.PathEscape(path["video_id"]) + "/download_url"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateVideoDownloadUrlAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateVideoDownloadUrlAliasWithContext(context.Background(), client, path, query, headers, body)
}

func CreateVideoDownloadUrlAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["video_id"] == "." || path["video_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/video/generations/" + url.PathEscape(path["video_id"]) + "/download_url"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateWebhookEndpoint(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateWebhookEndpointWithContext(context.Background(), client, path, query, headers, body)
}

func CreateWebhookEndpointWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/webhook-endpoints"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateWorkloadIdentityPolicy(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateWorkloadIdentityPolicyWithContext(context.Background(), client, path, query, headers, body)
}

func CreateWorkloadIdentityPolicyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/workload-identity/policies"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateWorkspace(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateWorkspaceWithContext(context.Background(), client, path, query, headers, body)
}

func CreateWorkspaceWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/workspaces"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateWorkspaceBudget(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateWorkspaceBudgetWithContext(context.Background(), client, path, query, headers, body)
}

func CreateWorkspaceBudgetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/budgets"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateWorkspaceDepartment(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateWorkspaceDepartmentWithContext(context.Background(), client, path, query, headers, body)
}

func CreateWorkspaceDepartmentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/departments"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateWorkspaceGroupMapping(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateWorkspaceGroupMappingWithContext(context.Background(), client, path, query, headers, body)
}

func CreateWorkspaceGroupMappingWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/group-mappings"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateWorkspaceInvite(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateWorkspaceInviteWithContext(context.Background(), client, path, query, headers, body)
}

func CreateWorkspaceInviteWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"]) + "/invites"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateWorkspaceNotificationDestination(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateWorkspaceNotificationDestinationWithContext(context.Background(), client, path, query, headers, body)
}

func CreateWorkspaceNotificationDestinationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/notifications/destinations"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func CreateWorkspaceScimToken(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return CreateWorkspaceScimTokenWithContext(context.Background(), client, path, query, headers, body)
}

func CreateWorkspaceScimTokenWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/scim/tokens"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteApiKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteApiKeyWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteApiKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/keys/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteClassifier(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteClassifierWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteClassifierWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/classifiers/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteDataContributionClassifier(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteDataContributionClassifierWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteDataContributionClassifierWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/data-contribution/classifiers/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteDepartmentBudget(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteDepartmentBudgetWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteDepartmentBudgetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/department-budgets/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteDynamicRoute(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteDynamicRouteWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteDynamicRouteWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/routing/dynamic-routes/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteGuardrail(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteGuardrailWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteGuardrailWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/guardrails/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteManagementKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteManagementKeyWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteManagementKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/management-keys/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteOAuthClient(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteOAuthClientWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteOAuthClientWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["client_id"] == "." || path["client_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/oauth-clients/" + url.PathEscape(path["client_id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteObservabilityDestination(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteObservabilityDestinationWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteObservabilityDestinationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/observability/destinations/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeletePreset(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeletePresetWithContext(context.Background(), client, path, query, headers, body)
}

func DeletePresetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/presets/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeletePresetLabel(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeletePresetLabelWithContext(context.Background(), client, path, query, headers, body)
}

func DeletePresetLabelWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["label"] == "." || path["label"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/presets/" + url.PathEscape(path["id"]) + "/labels/" + url.PathEscape(path["label"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeletePrivateModel(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeletePrivateModelWithContext(context.Background(), client, path, query, headers, body)
}

func DeletePrivateModelWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/private-models/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteProviderCredential(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteProviderCredentialWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteProviderCredentialWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/byok/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteRateLimitAssignment(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteRateLimitAssignmentWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteRateLimitAssignmentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/rate-limits/assignments/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteRateLimitPolicy(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteRateLimitPolicyWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteRateLimitPolicyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/rate-limits/policies/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteSpendRule(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteSpendRuleWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteSpendRuleWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/spend-rules/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteUserDataFile(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteUserDataFileWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteUserDataFileWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["file_id"] == "." || path["file_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/files/" + url.PathEscape(path["file_id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteVideo(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteVideoWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteVideoWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["video_id"] == "." || path["video_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/videos/" + url.PathEscape(path["video_id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteVideoAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteVideoAliasWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteVideoAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["video_id"] == "." || path["video_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/video/generations/" + url.PathEscape(path["video_id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteWebhookEndpoint(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteWebhookEndpointWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteWebhookEndpointWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/webhook-endpoints/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteWorkloadIdentityPolicy(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteWorkloadIdentityPolicyWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteWorkloadIdentityPolicyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workload-identity/policies/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteWorkspace(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteWorkspaceWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteWorkspaceWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteWorkspaceBudget(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteWorkspaceBudgetWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteWorkspaceBudgetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/budgets/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteWorkspaceDepartment(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteWorkspaceDepartmentWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteWorkspaceDepartmentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/identity/departments/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteWorkspaceDepartmentMember(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteWorkspaceDepartmentMemberWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteWorkspaceDepartmentMemberWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["departmentId"] == "." || path["departmentId"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["userId"] == "." || path["userId"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/identity/departments/" + url.PathEscape(path["departmentId"]) + "/members/" + url.PathEscape(path["userId"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteWorkspaceGroupMapping(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteWorkspaceGroupMappingWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteWorkspaceGroupMappingWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/identity/group-mappings/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteWorkspaceInvite(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteWorkspaceInviteWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteWorkspaceInviteWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["invite_id"] == "." || path["invite_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"]) + "/invites/" + url.PathEscape(path["invite_id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeleteWorkspaceNotificationDestination(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeleteWorkspaceNotificationDestinationWithContext(context.Background(), client, path, query, headers, body)
}

func DeleteWorkspaceNotificationDestinationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/notifications/destinations/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func DeployDynamicRouteVersion(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return DeployDynamicRouteVersionWithContext(context.Background(), client, path, query, headers, body)
}

func DeployDynamicRouteVersionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["version"] == "." || path["version"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/routing/dynamic-routes/" + url.PathEscape(path["id"]) + "/versions/" + url.PathEscape(path["version"]) + "/deploy"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ExportAnalyticsCsv(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (string, error) {
	return ExportAnalyticsCsvWithContext(context.Background(), client, path, query, headers, body)
}

func ExportAnalyticsCsvWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (string, error) {
	resolvedPath := "/analytics/export"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero string
		return zero, err
	}
	return string(data), nil
}

func FinalizeRealtimeSession(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return FinalizeRealtimeSessionWithContext(context.Background(), client, path, query, headers, body)
}

func FinalizeRealtimeSessionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["session_id"] == "." || path["session_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/audio/realtime/sessions/" + url.PathEscape(path["session_id"]) + "/finalize"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ForkPreset(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ForkPresetWithContext(context.Background(), client, path, query, headers, body)
}

func ForkPresetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/presets/" + url.PathEscape(path["id"]) + "/fork"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GenerateMusic(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GenerateMusicWithContext(context.Background(), client, path, query, headers, body)
}

func GenerateMusicWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/music/generate"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GenerateMusicAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GenerateMusicAliasWithContext(context.Background(), client, path, query, headers, body)
}

func GenerateMusicAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/music/generations"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetActivity(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetActivityWithContext(context.Background(), client, path, query, headers, body)
}

func GetActivityWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/activity"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetActivityAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetActivityAliasWithContext(context.Background(), client, path, query, headers, body)
}

func GetActivityAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/analytics"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetApiKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetApiKeyWithContext(context.Background(), client, path, query, headers, body)
}

func GetApiKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/keys/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetAutoRoutingSettings(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetAutoRoutingSettingsWithContext(context.Background(), client, path, query, headers, body)
}

func GetAutoRoutingSettingsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/routing/auto"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetClassifier(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetClassifierWithContext(context.Background(), client, path, query, headers, body)
}

func GetClassifierWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/classifiers/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetCredits(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetCreditsWithContext(context.Background(), client, path, query, headers, body)
}

func GetCreditsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/credits"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetCreditTopup(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetCreditTopupWithContext(context.Background(), client, path, query, headers, body)
}

func GetCreditTopupWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/credits/topups/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetCurrentApiKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetCurrentApiKeyWithContext(context.Background(), client, path, query, headers, body)
}

func GetCurrentApiKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/key"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetDataContributionSettings(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetDataContributionSettingsWithContext(context.Background(), client, path, query, headers, body)
}

func GetDataContributionSettingsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/data-contribution"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetDepartmentBudget(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetDepartmentBudgetWithContext(context.Background(), client, path, query, headers, body)
}

func GetDepartmentBudgetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/department-budgets/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetDynamicRoute(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetDynamicRouteWithContext(context.Background(), client, path, query, headers, body)
}

func GetDynamicRouteWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/routing/dynamic-routes/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetGatewayRequestLog(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetGatewayRequestLogWithContext(context.Background(), client, path, query, headers, body)
}

func GetGatewayRequestLogWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["requestId"] == "." || path["requestId"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/logs/" + url.PathEscape(path["requestId"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetGeneration(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetGenerationWithContext(context.Background(), client, path, query, headers, body)
}

func GetGenerationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/generations"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetGuardrail(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetGuardrailWithContext(context.Background(), client, path, query, headers, body)
}

func GetGuardrailWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/guardrails/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetHealth(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetHealthWithContext(context.Background(), client, path, query, headers, body)
}

func GetHealthWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/health"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetLiveSession(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetLiveSessionWithContext(context.Background(), client, path, query, headers, body)
}

func GetLiveSessionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["session_id"] == "." || path["session_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/live/sessions/" + url.PathEscape(path["session_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetManagementKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetManagementKeyWithContext(context.Background(), client, path, query, headers, body)
}

func GetManagementKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/management-keys/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetMe(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetMeWithContext(context.Background(), client, path, query, headers, body)
}

func GetMeWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/me"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetMusicGeneration(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetMusicGenerationWithContext(context.Background(), client, path, query, headers, body)
}

func GetMusicGenerationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["music_id"] == "." || path["music_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/music/generate/" + url.PathEscape(path["music_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetMusicGenerationAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetMusicGenerationAliasWithContext(context.Background(), client, path, query, headers, body)
}

func GetMusicGenerationAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["music_id"] == "." || path["music_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/music/generations/" + url.PathEscape(path["music_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetMyProfile(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetMyProfileWithContext(context.Background(), client, path, query, headers, body)
}

func GetMyProfileWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/me/profile"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetOAuthClient(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetOAuthClientWithContext(context.Background(), client, path, query, headers, body)
}

func GetOAuthClientWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["client_id"] == "." || path["client_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/oauth-clients/" + url.PathEscape(path["client_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetObservabilityDestination(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetObservabilityDestinationWithContext(context.Background(), client, path, query, headers, body)
}

func GetObservabilityDestinationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/observability/destinations/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetObservabilityLoggingPolicy(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetObservabilityLoggingPolicyWithContext(context.Background(), client, path, query, headers, body)
}

func GetObservabilityLoggingPolicyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/observability/logging-policy"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetPreset(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetPresetWithContext(context.Background(), client, path, query, headers, body)
}

func GetPresetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/presets/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetPresetPublisher(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetPresetPublisherWithContext(context.Background(), client, path, query, headers, body)
}

func GetPresetPublisherWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/presets/publisher"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetPresetTestRun(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetPresetTestRunWithContext(context.Background(), client, path, query, headers, body)
}

func GetPresetTestRunWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/preset-test-runs/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetPrivateModel(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetPrivateModelWithContext(context.Background(), client, path, query, headers, body)
}

func GetPrivateModelWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/private-models/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetProviderCredential(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetProviderCredentialWithContext(context.Background(), client, path, query, headers, body)
}

func GetProviderCredentialWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/byok/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetProviderDerankStatus(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetProviderDerankStatusWithContext(context.Background(), client, path, query, headers, body)
}

func GetProviderDerankStatusWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["provider_id"] == "." || path["provider_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/health/providers/" + url.PathEscape(path["provider_id"]) + "/derank"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetRateLimitAssignment(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetRateLimitAssignmentWithContext(context.Background(), client, path, query, headers, body)
}

func GetRateLimitAssignmentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/rate-limits/assignments/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetRateLimitPolicy(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetRateLimitPolicyWithContext(context.Background(), client, path, query, headers, body)
}

func GetRateLimitPolicyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/rate-limits/policies/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetRateLimitTier(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetRateLimitTierWithContext(context.Background(), client, path, query, headers, body)
}

func GetRateLimitTierWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/rate-limits/tier"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetResponse(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetResponseWithContext(context.Background(), client, path, query, headers, body)
}

func GetResponseWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["response_id"] == "." || path["response_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/responses/" + url.PathEscape(path["response_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetSpendRule(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetSpendRuleWithContext(context.Background(), client, path, query, headers, body)
}

func GetSpendRuleWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/spend-rules/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetThreeDContent(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetThreeDContentWithContext(context.Background(), client, path, query, headers, body)
}

func GetThreeDContentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["job_id"] == "." || path["job_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/3d/" + url.PathEscape(path["job_id"]) + "/content"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetThreeDJob(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetThreeDJobWithContext(context.Background(), client, path, query, headers, body)
}

func GetThreeDJobWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["job_id"] == "." || path["job_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/3d/" + url.PathEscape(path["job_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetTranscriptionModel(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetTranscriptionModelWithContext(context.Background(), client, path, query, headers, body)
}

func GetTranscriptionModelWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["author"] == "." || path["author"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["slug"] == "." || path["slug"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/audio/transcriptions/models/" + url.PathEscape(path["author"]) + "/" + url.PathEscape(path["slug"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetVideo(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetVideoWithContext(context.Background(), client, path, query, headers, body)
}

func GetVideoWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["video_id"] == "." || path["video_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/videos/" + url.PathEscape(path["video_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetVideoAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetVideoAliasWithContext(context.Background(), client, path, query, headers, body)
}

func GetVideoAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["video_id"] == "." || path["video_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/video/generations/" + url.PathEscape(path["video_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetVideoContent(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return GetVideoContentWithContext(context.Background(), client, path, query, headers, body)
}

func GetVideoContentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	if path["video_id"] == "." || path["video_id"] == ".." { var zero interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/videos/" + url.PathEscape(path["video_id"]) + "/content"
	response, err := client.RequestWithOptions("GET", resolvedPath, query, body, &RequestOptions{Context: ctx, Headers: headers})
	if err != nil {
		var zero interface{}
		return zero, err
	}
	data := response.Body
	if !response.isJSON() { return data, nil }
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func GetVideoContentAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return GetVideoContentAliasWithContext(context.Background(), client, path, query, headers, body)
}

func GetVideoContentAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	if path["video_id"] == "." || path["video_id"] == ".." { var zero interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/video/generations/" + url.PathEscape(path["video_id"]) + "/content"
	response, err := client.RequestWithOptions("GET", resolvedPath, query, body, &RequestOptions{Context: ctx, Headers: headers})
	if err != nil {
		var zero interface{}
		return zero, err
	}
	data := response.Body
	if !response.isJSON() { return data, nil }
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func GetWebhookEndpoint(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetWebhookEndpointWithContext(context.Background(), client, path, query, headers, body)
}

func GetWebhookEndpointWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/webhook-endpoints/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetWorkloadIdentityPolicy(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetWorkloadIdentityPolicyWithContext(context.Background(), client, path, query, headers, body)
}

func GetWorkloadIdentityPolicyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workload-identity/policies/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetWorkspace(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetWorkspaceWithContext(context.Background(), client, path, query, headers, body)
}

func GetWorkspaceWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetWorkspaceBudget(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetWorkspaceBudgetWithContext(context.Background(), client, path, query, headers, body)
}

func GetWorkspaceBudgetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/budgets/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetWorkspaceDirectory(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetWorkspaceDirectoryWithContext(context.Background(), client, path, query, headers, body)
}

func GetWorkspaceDirectoryWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/directory"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetWorkspaceNotificationSettings(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetWorkspaceNotificationSettingsWithContext(context.Background(), client, path, query, headers, body)
}

func GetWorkspaceNotificationSettingsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/notifications/settings"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetWorkspaceScim(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetWorkspaceScimWithContext(context.Background(), client, path, query, headers, body)
}

func GetWorkspaceScimWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/scim"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetWorkspaceSettings(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetWorkspaceSettingsWithContext(context.Background(), client, path, query, headers, body)
}

func GetWorkspaceSettingsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/settings"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func GetWorkspaceSso(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return GetWorkspaceSsoWithContext(context.Background(), client, path, query, headers, body)
}

func GetWorkspaceSsoWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/sso"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func InvalidateApiKeyCache(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return InvalidateApiKeyCacheWithContext(context.Background(), client, path, query, headers, body)
}

func InvalidateApiKeyCacheWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/keys/" + url.PathEscape(path["id"]) + "/invalidate"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func LiftSpendBlock(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return LiftSpendBlockWithContext(context.Background(), client, path, query, headers, body)
}

func LiftSpendBlockWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/spend-blocks/" + url.PathEscape(path["id"]) + "/lift"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListApiKeys(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListApiKeysWithContext(context.Background(), client, path, query, headers, body)
}

func ListApiKeysWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/keys"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListAuthorizedApps(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListAuthorizedAppsWithContext(context.Background(), client, path, query, headers, body)
}

func ListAuthorizedAppsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/me/authorized-apps"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListBatchCapabilities(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListBatchCapabilitiesWithContext(context.Background(), client, path, query, headers, body)
}

func ListBatchCapabilitiesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/batches/capabilities"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListBatchCapabilitiesAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListBatchCapabilitiesAliasWithContext(context.Background(), client, path, query, headers, body)
}

func ListBatchCapabilitiesAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/batch/capabilities"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListBatches(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListBatchesWithContext(context.Background(), client, path, query, headers, body)
}

func ListBatchesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/batches"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListBatchesAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListBatchesAliasWithContext(context.Background(), client, path, query, headers, body)
}

func ListBatchesAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/batch"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListBatchFiles(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return ListBatchFilesWithContext(context.Background(), client, path, query, headers, body)
}

func ListBatchFilesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	resolvedPath := "/batches/files"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero interface{}
		return zero, err
	}
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func ListBatchFilesAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return ListBatchFilesAliasWithContext(context.Background(), client, path, query, headers, body)
}

func ListBatchFilesAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	resolvedPath := "/batch/files"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero interface{}
		return zero, err
	}
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func ListBatchModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListBatchModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListBatchModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/batches/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListBatchModelsAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListBatchModelsAliasWithContext(context.Background(), client, path, query, headers, body)
}

func ListBatchModelsAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/batch/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListBatchRequests(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListBatchRequestsWithContext(context.Background(), client, path, query, headers, body)
}

func ListBatchRequestsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["batch_id"] == "." || path["batch_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batches/" + url.PathEscape(path["batch_id"]) + "/requests"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListBatchRequestsAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListBatchRequestsAliasWithContext(context.Background(), client, path, query, headers, body)
}

func ListBatchRequestsAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batch/" + url.PathEscape(path["id"]) + "/requests"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListClassifiers(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListClassifiersWithContext(context.Background(), client, path, query, headers, body)
}

func ListClassifiersWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/classifiers"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListDataModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListDataModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListDataModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/data/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListDepartmentBudgets(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListDepartmentBudgetsWithContext(context.Background(), client, path, query, headers, body)
}

func ListDepartmentBudgetsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/department-budgets"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListDynamicRoutes(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListDynamicRoutesWithContext(context.Background(), client, path, query, headers, body)
}

func ListDynamicRoutesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/routing/dynamic-routes"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListEmbeddingModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListEmbeddingModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListEmbeddingModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/embeddings/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListEndpoints(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListEndpointsWithContext(context.Background(), client, path, query, headers, body)
}

func ListEndpointsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/endpoints"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListFiles(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return ListFilesWithContext(context.Background(), client, path, query, headers, body)
}

func ListFilesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	resolvedPath := "/files"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero interface{}
		return zero, err
	}
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func ListGatewayFeedback(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListGatewayFeedbackWithContext(context.Background(), client, path, query, headers, body)
}

func ListGatewayFeedbackWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/feedback"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListGatewayObservabilityEvents(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListGatewayObservabilityEventsWithContext(context.Background(), client, path, query, headers, body)
}

func ListGatewayObservabilityEventsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/events"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListGatewayRequestLogs(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListGatewayRequestLogsWithContext(context.Background(), client, path, query, headers, body)
}

func ListGatewayRequestLogsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/logs"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListGuardrailKeys(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListGuardrailKeysWithContext(context.Background(), client, path, query, headers, body)
}

func ListGuardrailKeysWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/guardrails/" + url.PathEscape(path["id"]) + "/keys"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListGuardrailMembers(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListGuardrailMembersWithContext(context.Background(), client, path, query, headers, body)
}

func ListGuardrailMembersWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/guardrails/" + url.PathEscape(path["id"]) + "/members"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListGuardrails(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListGuardrailsWithContext(context.Background(), client, path, query, headers, body)
}

func ListGuardrailsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/guardrails"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListImageModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListImageModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListImageModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/images/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListManagementKeys(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListManagementKeysWithContext(context.Background(), client, path, query, headers, body)
}

func ListManagementKeysWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/management-keys"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListModelEndpoints(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListModelEndpointsWithContext(context.Background(), client, path, query, headers, body)
}

func ListModelEndpointsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["author"] == "." || path["author"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["slug"] == "." || path["slug"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/models/" + url.PathEscape(path["author"]) + "/" + url.PathEscape(path["slug"]) + "/endpoints"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListMyJoinRequests(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListMyJoinRequestsWithContext(context.Background(), client, path, query, headers, body)
}

func ListMyJoinRequestsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/invites/requests"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListOAuthClients(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListOAuthClientsWithContext(context.Background(), client, path, query, headers, body)
}

func ListOAuthClientsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/oauth-clients"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListObservabilityDestinations(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListObservabilityDestinationsWithContext(context.Background(), client, path, query, headers, body)
}

func ListObservabilityDestinationsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/observability/destinations"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListOrganisations(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListOrganisationsWithContext(context.Background(), client, path, query, headers, body)
}

func ListOrganisationsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/organisations"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListPresetLabels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListPresetLabelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListPresetLabelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/presets/" + url.PathEscape(path["id"]) + "/labels"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListPresets(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListPresetsWithContext(context.Background(), client, path, query, headers, body)
}

func ListPresetsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/presets"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListPresetTestRuns(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListPresetTestRunsWithContext(context.Background(), client, path, query, headers, body)
}

func ListPresetTestRunsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/preset-test-runs"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListPresetVersions(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListPresetVersionsWithContext(context.Background(), client, path, query, headers, body)
}

func ListPresetVersionsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/presets/" + url.PathEscape(path["id"]) + "/versions"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListPricingModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListPricingModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListPricingModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/pricing/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListPrivateModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListPrivateModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListPrivateModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/private-models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListProviderCredentials(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListProviderCredentialsWithContext(context.Background(), client, path, query, headers, body)
}

func ListProviderCredentialsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/byok"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListProviders(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListProvidersWithContext(context.Background(), client, path, query, headers, body)
}

func ListProvidersWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/providers"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListRateLimitAssignments(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListRateLimitAssignmentsWithContext(context.Background(), client, path, query, headers, body)
}

func ListRateLimitAssignmentsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/rate-limits/assignments"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListRateLimitPolicies(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListRateLimitPoliciesWithContext(context.Background(), client, path, query, headers, body)
}

func ListRateLimitPoliciesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/rate-limits/policies"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListRerankModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListRerankModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListRerankModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/rerank/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListSpeechModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListSpeechModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListSpeechModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/audio/speech/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListSpendBlocks(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListSpendBlocksWithContext(context.Background(), client, path, query, headers, body)
}

func ListSpendBlocksWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/spend-blocks"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListSpendRuleHistory(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListSpendRuleHistoryWithContext(context.Background(), client, path, query, headers, body)
}

func ListSpendRuleHistoryWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/spend-rules/" + url.PathEscape(path["id"]) + "/history"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListSpendRules(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListSpendRulesWithContext(context.Background(), client, path, query, headers, body)
}

func ListSpendRulesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/spend-rules"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListSuccessorReplacements(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListSuccessorReplacementsWithContext(context.Background(), client, path, query, headers, body)
}

func ListSuccessorReplacementsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/routing/successor/replacements"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListTeamModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListTeamModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListTeamModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/models/me"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListTranscriptionModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListTranscriptionModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListTranscriptionModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/audio/transcriptions/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListVideoModels(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListVideoModelsWithContext(context.Background(), client, path, query, headers, body)
}

func ListVideoModelsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/videos/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListVideoModelsAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListVideoModelsAliasWithContext(context.Background(), client, path, query, headers, body)
}

func ListVideoModelsAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/video/generations/models"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListVideos(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListVideosWithContext(context.Background(), client, path, query, headers, body)
}

func ListVideosWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/videos"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListVideosAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListVideosAliasWithContext(context.Background(), client, path, query, headers, body)
}

func ListVideosAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/video/generations"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWebhookEndpoints(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWebhookEndpointsWithContext(context.Background(), client, path, query, headers, body)
}

func ListWebhookEndpointsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/webhook-endpoints"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkloadIdentityPolicies(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkloadIdentityPoliciesWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkloadIdentityPoliciesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/workload-identity/policies"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceApps(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceAppsWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceAppsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/apps"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceAuditEvents(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceAuditEventsWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceAuditEventsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/audit-events"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceBudgets(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceBudgetsWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceBudgetsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/budgets"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceDepartments(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceDepartmentsWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceDepartmentsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/departments"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceGroupMappings(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceGroupMappingsWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceGroupMappingsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/group-mappings"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceInvites(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceInvitesWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceInvitesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"]) + "/invites"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceJoinRequests(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceJoinRequestsWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceJoinRequestsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"]) + "/join-requests"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceMembers(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceMembersWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceMembersWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"]) + "/members"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceNotificationDestinations(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceNotificationDestinationsWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceNotificationDestinationsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/notifications/destinations"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceNotificationRoutes(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceNotificationRoutesWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceNotificationRoutesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/notifications/routes"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaces(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspacesWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspacesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/workspaces"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ListWorkspaceScimAuditEvents(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ListWorkspaceScimAuditEventsWithContext(context.Background(), client, path, query, headers, body)
}

func ListWorkspaceScimAuditEventsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/scim/audit"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func MakeDecision(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return MakeDecisionWithContext(context.Background(), client, path, query, headers, body)
}

func MakeDecisionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	resolvedPath := "/decisions"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero interface{}
		return zero, err
	}
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func MergeWorkspaceApp(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return MergeWorkspaceAppWithContext(context.Background(), client, path, query, headers, body)
}

func MergeWorkspaceAppWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/apps/" + url.PathEscape(path["id"]) + "/merge"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func PreviewSpendRule(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return PreviewSpendRuleWithContext(context.Background(), client, path, query, headers, body)
}

func PreviewSpendRuleWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/spend-rules/" + url.PathEscape(path["id"]) + "/preview"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func PublishPresetVersion(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return PublishPresetVersionWithContext(context.Background(), client, path, query, headers, body)
}

func PublishPresetVersionWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/presets/" + url.PathEscape(path["id"]) + "/versions"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RaiseRateLimitTier(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RaiseRateLimitTierWithContext(context.Background(), client, path, query, headers, body)
}

func RaiseRateLimitTierWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/rate-limits/tier/raise"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ReduceAuthorizedAppScopes(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ReduceAuthorizedAppScopesWithContext(context.Background(), client, path, query, headers, body)
}

func ReduceAuthorizedAppScopesWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/me/authorized-apps/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RegenerateOAuthClientSecret(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RegenerateOAuthClientSecretWithContext(context.Background(), client, path, query, headers, body)
}

func RegenerateOAuthClientSecretWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["client_id"] == "." || path["client_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/oauth-clients/" + url.PathEscape(path["client_id"]) + "/regenerate-secret"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RejectWorkspaceJoinRequest(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RejectWorkspaceJoinRequestWithContext(context.Background(), client, path, query, headers, body)
}

func RejectWorkspaceJoinRequestWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["request_id"] == "." || path["request_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"]) + "/join-requests/" + url.PathEscape(path["request_id"]) + "/reject"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RemoveGuardrailKeys(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RemoveGuardrailKeysWithContext(context.Background(), client, path, query, headers, body)
}

func RemoveGuardrailKeysWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/guardrails/" + url.PathEscape(path["id"]) + "/keys/remove"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RemoveGuardrailMembers(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RemoveGuardrailMembersWithContext(context.Background(), client, path, query, headers, body)
}

func RemoveGuardrailMembersWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/guardrails/" + url.PathEscape(path["id"]) + "/members/remove"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RemoveSuccessorReplacement(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RemoveSuccessorReplacementWithContext(context.Background(), client, path, query, headers, body)
}

func RemoveSuccessorReplacementWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/routing/successor/replacements"
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RemoveWorkspaceMembers(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RemoveWorkspaceMembersWithContext(context.Background(), client, path, query, headers, body)
}

func RemoveWorkspaceMembersWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"]) + "/members/remove"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ReorderProviderCredentials(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ReorderProviderCredentialsWithContext(context.Background(), client, path, query, headers, body)
}

func ReorderProviderCredentialsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/byok/reorder"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ReplaceDynamicRouteKeys(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ReplaceDynamicRouteKeysWithContext(context.Background(), client, path, query, headers, body)
}

func ReplaceDynamicRouteKeysWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/routing/dynamic-routes/" + url.PathEscape(path["id"]) + "/keys"
	data, err := client.RequestWithContext(ctx, "PUT", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ReplaceGuardrailKeys(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ReplaceGuardrailKeysWithContext(context.Background(), client, path, query, headers, body)
}

func ReplaceGuardrailKeysWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/guardrails/" + url.PathEscape(path["id"]) + "/keys"
	data, err := client.RequestWithContext(ctx, "PUT", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func ReportLeakedKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return ReportLeakedKeyWithContext(context.Background(), client, path, query, headers, body)
}

func ReportLeakedKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/security/report-leaked-key"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RetrieveBatch(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RetrieveBatchWithContext(context.Background(), client, path, query, headers, body)
}

func RetrieveBatchWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["batch_id"] == "." || path["batch_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batches/" + url.PathEscape(path["batch_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RetrieveBatchAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RetrieveBatchAliasWithContext(context.Background(), client, path, query, headers, body)
}

func RetrieveBatchAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batch/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RetrieveBatchFile(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RetrieveBatchFileWithContext(context.Background(), client, path, query, headers, body)
}

func RetrieveBatchFileWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["file_id"] == "." || path["file_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batches/files/" + url.PathEscape(path["file_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RetrieveBatchFileAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RetrieveBatchFileAliasWithContext(context.Background(), client, path, query, headers, body)
}

func RetrieveBatchFileAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["file_id"] == "." || path["file_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batch/files/" + url.PathEscape(path["file_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RetrieveBatchFileContent(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return RetrieveBatchFileContentWithContext(context.Background(), client, path, query, headers, body)
}

func RetrieveBatchFileContentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	if path["file_id"] == "." || path["file_id"] == ".." { var zero interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batches/files/" + url.PathEscape(path["file_id"]) + "/content"
	response, err := client.RequestWithOptions("GET", resolvedPath, query, body, &RequestOptions{Context: ctx, Headers: headers})
	if err != nil {
		var zero interface{}
		return zero, err
	}
	data := response.Body
	if !response.isJSON() { return data, nil }
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func RetrieveBatchFileContentAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return RetrieveBatchFileContentAliasWithContext(context.Background(), client, path, query, headers, body)
}

func RetrieveBatchFileContentAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	if path["file_id"] == "." || path["file_id"] == ".." { var zero interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batch/files/" + url.PathEscape(path["file_id"]) + "/content"
	response, err := client.RequestWithOptions("GET", resolvedPath, query, body, &RequestOptions{Context: ctx, Headers: headers})
	if err != nil {
		var zero interface{}
		return zero, err
	}
	data := response.Body
	if !response.isJSON() { return data, nil }
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func RetrieveBatchResults(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (string, error) {
	return RetrieveBatchResultsWithContext(context.Background(), client, path, query, headers, body)
}

func RetrieveBatchResultsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (string, error) {
	if path["batch_id"] == "." || path["batch_id"] == ".." { var zero string; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batches/" + url.PathEscape(path["batch_id"]) + "/results"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero string
		return zero, err
	}
	return string(data), nil
}

func RetrieveBatchResultsAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (string, error) {
	return RetrieveBatchResultsAliasWithContext(context.Background(), client, path, query, headers, body)
}

func RetrieveBatchResultsAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (string, error) {
	if path["id"] == "." || path["id"] == ".." { var zero string; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/batch/" + url.PathEscape(path["id"]) + "/results"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero string
		return zero, err
	}
	return string(data), nil
}

func RetrieveFile(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RetrieveFileWithContext(context.Background(), client, path, query, headers, body)
}

func RetrieveFileWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["file_id"] == "." || path["file_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/files/" + url.PathEscape(path["file_id"])
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RetrieveFileContent(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	return RetrieveFileContentWithContext(context.Background(), client, path, query, headers, body)
}

func RetrieveFileContentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (interface{}, error) {
	if path["file_id"] == "." || path["file_id"] == ".." { var zero interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/files/" + url.PathEscape(path["file_id"]) + "/content"
	response, err := client.RequestWithOptions("GET", resolvedPath, query, body, &RequestOptions{Context: ctx, Headers: headers})
	if err != nil {
		var zero interface{}
		return zero, err
	}
	data := response.Body
	if !response.isJSON() { return data, nil }
	var out interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero interface{}
		return zero, err
	}
	return out, nil
}

func RevokeAuthorizedApp(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RevokeAuthorizedAppWithContext(context.Background(), client, path, query, headers, body)
}

func RevokeAuthorizedAppWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/me/authorized-apps/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RevokeWorkspaceScimToken(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RevokeWorkspaceScimTokenWithContext(context.Background(), client, path, query, headers, body)
}

func RevokeWorkspaceScimTokenWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/identity/scim/tokens/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "DELETE", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RotateApiKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RotateApiKeyWithContext(context.Background(), client, path, query, headers, body)
}

func RotateApiKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/keys/" + url.PathEscape(path["id"]) + "/rotate"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RotateWebhookEndpointSecret(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RotateWebhookEndpointSecretWithContext(context.Background(), client, path, query, headers, body)
}

func RotateWebhookEndpointSecretWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/webhook-endpoints/" + url.PathEscape(path["id"]) + "/rotate-secret"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func RotateWorkspaceNotificationDestinationSecret(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return RotateWorkspaceNotificationDestinationSecretWithContext(context.Background(), client, path, query, headers, body)
}

func RotateWorkspaceNotificationDestinationSecretWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/notifications/destinations/" + url.PathEscape(path["id"]) + "/rotate-secret"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func SaveSuccessorReplacement(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return SaveSuccessorReplacementWithContext(context.Background(), client, path, query, headers, body)
}

func SaveSuccessorReplacementWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/routing/successor/replacements"
	data, err := client.RequestWithContext(ctx, "PUT", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func SendLiveFunctionCallOutput(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return SendLiveFunctionCallOutputWithContext(context.Background(), client, path, query, headers, body)
}

func SendLiveFunctionCallOutputWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["session_id"] == "." || path["session_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/live/sessions/" + url.PathEscape(path["session_id"]) + "/function_call_output"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func SendObservabilityDestinationSample(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return SendObservabilityDestinationSampleWithContext(context.Background(), client, path, query, headers, body)
}

func SendObservabilityDestinationSampleWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/observability/destinations/" + url.PathEscape(path["id"]) + "/sample"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func SetPresetLabel(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return SetPresetLabelWithContext(context.Background(), client, path, query, headers, body)
}

func SetPresetLabelWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["label"] == "." || path["label"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/presets/" + url.PathEscape(path["id"]) + "/labels/" + url.PathEscape(path["label"])
	data, err := client.RequestWithContext(ctx, "PUT", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func SetWorkspaceDepartmentMember(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return SetWorkspaceDepartmentMemberWithContext(context.Background(), client, path, query, headers, body)
}

func SetWorkspaceDepartmentMemberWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["departmentId"] == "." || path["departmentId"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["userId"] == "." || path["userId"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/identity/departments/" + url.PathEscape(path["departmentId"]) + "/members/" + url.PathEscape(path["userId"])
	data, err := client.RequestWithContext(ctx, "PUT", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func SummarizeGatewayFeedback(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return SummarizeGatewayFeedbackWithContext(context.Background(), client, path, query, headers, body)
}

func SummarizeGatewayFeedbackWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/feedback/summary"
	data, err := client.RequestWithContext(ctx, "GET", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func TestClassifier(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return TestClassifierWithContext(context.Background(), client, path, query, headers, body)
}

func TestClassifierWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/classifiers/test"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func TestObservabilityDestination(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return TestObservabilityDestinationWithContext(context.Background(), client, path, query, headers, body)
}

func TestObservabilityDestinationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/observability/destinations/" + url.PathEscape(path["id"]) + "/test"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func TestObservabilityDestinationConfig(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return TestObservabilityDestinationConfigWithContext(context.Background(), client, path, query, headers, body)
}

func TestObservabilityDestinationConfigWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/observability/destinations/test"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func TestSpendRule(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return TestSpendRuleWithContext(context.Background(), client, path, query, headers, body)
}

func TestSpendRuleWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/spend-rules/" + url.PathEscape(path["id"]) + "/test"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func TestWebhookEndpoint(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return TestWebhookEndpointWithContext(context.Background(), client, path, query, headers, body)
}

func TestWebhookEndpointWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/webhook-endpoints/" + url.PathEscape(path["id"]) + "/test"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func TestWorkspaceNotificationDestination(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return TestWorkspaceNotificationDestinationWithContext(context.Background(), client, path, query, headers, body)
}

func TestWorkspaceNotificationDestinationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/notifications/destinations/" + url.PathEscape(path["id"]) + "/test"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func TestWorkspaceNotificationDestinationConfig(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return TestWorkspaceNotificationDestinationConfigWithContext(context.Background(), client, path, query, headers, body)
}

func TestWorkspaceNotificationDestinationConfigWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/notifications/destinations/test"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateApiKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateApiKeyWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateApiKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/keys/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateAutoRoutingSettings(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateAutoRoutingSettingsWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateAutoRoutingSettingsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/routing/auto"
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateClassifier(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateClassifierWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateClassifierWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/classifiers/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateDataContributionClassifier(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateDataContributionClassifierWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateDataContributionClassifierWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/data-contribution/classifiers/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateDataContributionConsent(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateDataContributionConsentWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateDataContributionConsentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/data-contribution/consent"
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateDepartmentBudget(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateDepartmentBudgetWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateDepartmentBudgetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/department-budgets/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateDynamicRoute(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateDynamicRouteWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateDynamicRouteWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/routing/dynamic-routes/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateGuardrail(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateGuardrailWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateGuardrailWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/guardrails/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateManagementKey(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateManagementKeyWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateManagementKeyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/management-keys/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateMyProfile(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateMyProfileWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateMyProfileWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/me/profile"
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateOAuthClient(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateOAuthClientWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateOAuthClientWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["client_id"] == "." || path["client_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/oauth-clients/" + url.PathEscape(path["client_id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateObservabilityDestination(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateObservabilityDestinationWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateObservabilityDestinationWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/observability/destinations/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateObservabilityLoggingPolicy(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateObservabilityLoggingPolicyWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateObservabilityLoggingPolicyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/observability/logging-policy"
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdatePreset(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdatePresetWithContext(context.Background(), client, path, query, headers, body)
}

func UpdatePresetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/presets/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdatePresetPublisher(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdatePresetPublisherWithContext(context.Background(), client, path, query, headers, body)
}

func UpdatePresetPublisherWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/presets/publisher"
	data, err := client.RequestWithContext(ctx, "PUT", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdatePresetTestRun(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdatePresetTestRunWithContext(context.Background(), client, path, query, headers, body)
}

func UpdatePresetTestRunWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/preset-test-runs/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdatePrivateModel(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdatePrivateModelWithContext(context.Background(), client, path, query, headers, body)
}

func UpdatePrivateModelWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/private-models/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateProviderCredential(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateProviderCredentialWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateProviderCredentialWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/byok/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateRateLimitAssignment(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateRateLimitAssignmentWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateRateLimitAssignmentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/rate-limits/assignments/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateRateLimitPolicy(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateRateLimitPolicyWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateRateLimitPolicyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/rate-limits/policies/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateSpendRule(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateSpendRuleWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateSpendRuleWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/spend-rules/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWebhookEndpoint(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWebhookEndpointWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWebhookEndpointWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/webhook-endpoints/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkloadIdentityPolicy(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkloadIdentityPolicyWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkloadIdentityPolicyWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workload-identity/policies/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspace(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceApp(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceAppWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceAppWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/apps/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceBudget(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceBudgetWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceBudgetWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/budgets/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceDepartment(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceDepartmentWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceDepartmentWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/identity/departments/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceDirectoryMember(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceDirectoryMemberWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceDirectoryMemberWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/identity/directory/members/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PUT", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceGroupMapping(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceGroupMappingWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceGroupMappingWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/identity/group-mappings/" + url.PathEscape(path["id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceMemberRole(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceMemberRoleWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceMemberRoleWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["id"] == "." || path["id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	if path["user_id"] == "." || path["user_id"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/workspaces/" + url.PathEscape(path["id"]) + "/members/" + url.PathEscape(path["user_id"])
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceNotificationRoute(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceNotificationRouteWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceNotificationRouteWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	if path["eventKind"] == "." || path["eventKind"] == ".." { var zero map[string]interface{}; return zero, errors.New("Dot segments are not valid path parameters") }
	resolvedPath := "/notifications/routes/" + url.PathEscape(path["eventKind"])
	data, err := client.RequestWithContext(ctx, "PUT", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceNotificationSettings(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceNotificationSettingsWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceNotificationSettingsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/notifications/settings"
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceScim(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceScimWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceScimWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/scim"
	data, err := client.RequestWithContext(ctx, "PUT", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceSettings(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceSettingsWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceSettingsWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/settings"
	data, err := client.RequestWithContext(ctx, "PATCH", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UpdateWorkspaceSso(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UpdateWorkspaceSsoWithContext(context.Background(), client, path, query, headers, body)
}

func UpdateWorkspaceSsoWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/identity/sso"
	data, err := client.RequestWithContext(ctx, "PUT", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UploadBatchFile(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UploadBatchFileWithContext(context.Background(), client, path, query, headers, body)
}

func UploadBatchFileWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/batches/files"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UploadBatchFileAlias(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UploadBatchFileAliasWithContext(context.Background(), client, path, query, headers, body)
}

func UploadBatchFileAliasWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/batch/files"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}

func UploadFile(client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	return UploadFileWithContext(context.Background(), client, path, query, headers, body)
}

func UploadFileWithContext(ctx context.Context, client *Client, path map[string]string, query map[string]string, headers map[string]string, body any) (map[string]interface{}, error) {
	resolvedPath := "/files"
	data, err := client.RequestWithContext(ctx, "POST", resolvedPath, query, headers, body)
	if err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	var out map[string]interface{}
	if err := DecodeJSON(data, &out); err != nil {
		var zero map[string]interface{}
		return zero, err
	}
	return out, nil
}
