// Answers several callers of an async function with one run of it. While a run
// is under way, later callers wait and share the next one: it starts after they
// asked, so nobody gets an answer older than their question.
export function shared(run) {
  let running = null;
  let next = null;
  const start = () => {
    next = null;
    const answer = run().finally(() => {
      if (running === answer) running = null;
    });
    running = answer;
    return answer;
  };
  return () => (running ? (next ??= running.then(start, start)) : start());
}
