use std::cell::RefCell;
use std::collections::HashMap;
use phaseo::client::{Client, Response, Transport};

struct Capture(RefCell<Vec<String>>);

#[test]
fn generation_requires_an_id_before_sending() {
    let client = Client::new("https://example.test/v1".into(), Capture(RefCell::default()));
    for params in [HashMap::new(), HashMap::from([("id".into(), String::new())])] {
        assert!(phaseo::operations::getGeneration(&client, &params, None).is_err());
    }
    assert!(client.transport.0.borrow().is_empty());
}

#[test]
fn only_declared_query_parameters_are_sent_once() {
    let client = Client::new("https://example.test/v1".into(), Capture(RefCell::default()));
    let params = HashMap::from([
        ("id".into(), "a /+?&id=#%é".into()),
        ("format".into(), "..".into()),
        ("include".into(), "a&b".into()),
    ]);
    phaseo::operations::getGeneration(&client, &params, None).unwrap();
    phaseo::operations::listModels(&client, &params, None).unwrap();
    phaseo::operations::listModels(&client, &HashMap::new(), None).unwrap();
    assert_eq!(client.transport.0.borrow().as_slice(), [
        "https://example.test/v1/generations?id=a%20%2F%2B%3F%26id%3D%23%25%C3%A9",
        "https://example.test/v1/models?format=..&include=a%26b",
        "https://example.test/v1/models",
    ]);
}

impl Transport for Capture {
    fn request(&self, _: &str, url: &str, _: Option<&str>, _: &HashMap<String, String>) -> Result<Response, String> {
        self.0.borrow_mut().push(url.into());
        Ok(Response { status: 200, headers: HashMap::new(), body: "{}".into() })
    }
}
#[test]
fn capability_parameters_cannot_change_the_authenticated_path() {
    let client = Client::new("https://example.test/v1".into(), Capture(RefCell::new(vec![])));
    for value in [".", ".."] {
        let path = HashMap::from([("author".into(), value.into()), ("slug".into(), "model".into())]);
        assert!(phaseo::operations::listModelEndpoints(&client, &path, None).is_err());
    }
    assert!(client.transport.0.borrow().is_empty());
    let path = HashMap::from([("author".into(), "author".into()), ("slug".into(), "model.1?x#fragment/a".into())]);
    phaseo::operations::listModelEndpoints(&client, &path, None).unwrap();
    assert_eq!(client.transport.0.borrow()[0], "https://example.test/v1/models/author/model.1%3Fx%23fragment%2Fa/endpoints");
}
