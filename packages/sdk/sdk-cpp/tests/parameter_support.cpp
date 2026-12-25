#include <cassert>
#include <map>
#include <string>
#include "../src/phaseo.hpp"

struct Capture final : phaseo::gen::Transport {
  std::vector<std::string> urls;
  phaseo::gen::Response request(const std::string&, const std::string& url,
      const std::string&, const std::map<std::string, std::string>&) override {
    urls.push_back(url);
    return {200, {}, "{}"};
  }
};

void check_query_parameters() {
  Capture capture;
  phaseo::gen::Client client("https://example.test/v1", &capture);
  using Params = std::map<std::string, std::string>;
  for (const auto& params : {Params{}, Params{{"id", ""}}}) {
    bool rejected = false;
    try { phaseo::gen::GetGeneration(client, params); }
    catch (const std::invalid_argument&) { rejected = true; }
    assert(rejected);
  }
  assert(capture.urls.empty());
  const Params params{{"id", "a /+?&id=#%\xC3\xA9"}, {"format", ".."}, {"include", "a&b"}};
  phaseo::gen::GetGeneration(client, params);
  phaseo::gen::ListModels(client, params);
  phaseo::gen::ListModels(client);
  assert((capture.urls == std::vector<std::string>{
    "https://example.test/v1/generations?id=a%20%2F%2B%3F%26id%3D%23%25%C3%A9",
    "https://example.test/v1/models?format=..&include=a%26b",
    "https://example.test/v1/models",
  }));
}

int main() {
  check_query_parameters();
  assert(phaseo::gen::path_segment("model.1?x#fragment") == "model.1%3Fx%23fragment");
  assert(phaseo::gen::path_segment("a/b") == "a%2Fb");
  for (const auto& value : {".", ".."}) {
    bool rejected = false;
    try { phaseo::gen::path_segment(value); } catch (const std::invalid_argument&) { rejected = true; }
    assert(rejected);
  }
  phaseo::ModelEndpointCapabilities model;
  model.id = "openai/example";
  model.endpoints.push_back({
    {"id", std::string("openai:responses")}, {"endpoint", std::string("responses")}, {"routable", true}, {"status", std::string("active")},
    {"provider", std::map<std::string,std::any>{{"id",std::string("openai")}}},
    {"capabilities", std::map<std::string,std::any>{{"parameters",std::vector<std::string>{"temperature"}},{"parameter_details",std::map<std::string,std::any>{{"temperature",std::map<std::string,std::any>{{"supported",true},{"minimum",0.0},{"maximum",1.0}}}}}}}
  });
  auto report = phaseo::CheckParameterSupport(model, {{"temperature", 1.5}});
  assert(!report.ok);
  assert(report.parameters[0].status == "supported");
  assert(report.parameters[0].accepted_by.empty());
}
