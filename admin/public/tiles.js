// Keeps the elements of a list from one redraw to the next. The page redraws
// after every click and every event from the server, and building each tile
// again (its picture, its buttons) took most of that time.

// draw(container, items): items are { key, shows, build }. An item's element is
// kept for as long as `shows`, everything its look and its buttons depend on,
// stays the same; otherwise build() makes a new one.
export function keptList(container) {
  let kept = new Map(); // key → { shows, node }
  return (items) => {
    const next = new Map();
    for (const { key, shows, build } of items) {
      const now = JSON.stringify(shows);
      const before = kept.get(key);
      next.set(key, before?.shows === now ? before : { shows: now, node: build() });
    }
    kept = next;
    arrange(container, [...next.values()].map(({ node }) => node));
  };
}

// Makes nodes the container's children, in this order, and touches only those
// that are out of place (a moved element loses the keyboard focus).
export function arrange(container, nodes) {
  const wanted = new Set(nodes);
  for (const child of [...container.children]) if (!wanted.has(child)) child.remove();
  let at = container.firstElementChild;
  for (const node of nodes) {
    if (node === at) at = at.nextElementSibling;
    else if (at && node === at.nextElementSibling) {
      // The one in the way belongs further down: out, until its turn comes.
      at.remove();
      at = node.nextElementSibling;
    } else container.insertBefore(node, at);
  }
}
