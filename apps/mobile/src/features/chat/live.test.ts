import { getLive, liveShapes, setLive, type LiveAnswer } from "./live";

const waiting: LiveAnswer = { content: "", reasoning: "", phase: "waiting", boundaries: [] };

test("short answers update their live state without invalidating conversation lists", () => {
  const changed = jest.fn();
  const unsubscribe = liveShapes.subscribe(changed);
  try {
    for (const id of ["a", "b", "c", "d"]) {
      setLive(id, waiting);
      setLive(id, { ...waiting, phase: "summarising" });
      expect(getLive(id)?.phase).toBe("summarising");
      setLive(id, { ...waiting, phase: "streaming", content: "Hello" });
      expect(getLive(id)?.content).toBe("Hello");
      setLive(id, null);
      expect(getLive(id)).toBeNull();
    }
    expect(changed).toHaveBeenCalledTimes(0);
  } finally {
    unsubscribe();
  }
});

test("adding and clearing finished chunks still invalidates the list", () => {
  const changed = jest.fn();
  const unsubscribe = liveShapes.subscribe(changed);
  try {
    const answer: LiveAnswer = { ...waiting, phase: "streaming", content: "One\n\nTwo", boundaries: [5] };
    setLive("long", waiting);
    setLive("long", answer);
    setLive("long", { ...answer, content: "One\n\nTwo more" });
    expect(changed).toHaveBeenCalledTimes(1);
    setLive("long", null);
    expect(changed).toHaveBeenCalledTimes(2);
  } finally {
    unsubscribe();
  }
});
