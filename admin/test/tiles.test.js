import assert from "node:assert/strict";
import { test } from "node:test";
import { arrange, keptList } from "../public/tiles.js";

// As much of an element as tiles.js uses.
class Element {
  parent = null;
  children = [];
  moves = 0; // how often a child was put in
  get firstElementChild() {
    return this.children[0] ?? null;
  }
  get nextElementSibling() {
    return this.parent.children[this.parent.children.indexOf(this) + 1] ?? null;
  }
  remove() {
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = null;
  }
  insertBefore(node, before) {
    if (node.parent) node.remove();
    this.children.splice(before ? this.children.indexOf(before) : this.children.length, 0, node);
    node.parent = this;
    this.moves++;
  }
}

test("arrange: any order from any other, moving little", () => {
  const nodes = Array.from({ length: 6 }, () => new Element());
  const container = new Element();
  const orders = (list) => (list.length < 2 ? [list] : list.flatMap((node, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [node, ...rest])));
  for (const order of orders(nodes)) {
    arrange(container, nodes);
    arrange(container, order);
    assert.ok(container.children.length === 6 && order.every((node, i) => container.children[i] === node));
  }

  // One tile moved, up or down however far, is one element put back in.
  const [a, b, c, d, e, f] = nodes;
  for (const order of [[f, a, b, c, d, e], [b, c, d, e, f, a], [a, c, b, d, e, f], [a, b, c, d, e, f]]) {
    arrange(container, nodes);
    container.moves = 0;
    arrange(container, order);
    assert.equal(container.moves, order.every((node, i) => node === nodes[i]) ? 0 : 1);
  }

  // Some gone, one new, and something the page didn't put there.
  const added = new Element();
  container.insertBefore(new Element(), c);
  arrange(container, [added, d, b]);
  assert.ok([added, d, b].every((node, i) => container.children[i] === node) && container.children.length === 3);
  arrange(container, []);
  assert.equal(container.children.length, 0);
});

test("keptList: an element is built again only when what it shows changes", () => {
  const container = new Element();
  const draw = keptList(container);
  let built = [];
  const items = (list) => list.map(([key, ...shows]) => ({ key, shows, build: () => (built.push(key), new Element()) }));
  draw(items([["a", 0], ["b", 1], ["c", 2]]));
  const [a, b, c] = container.children;
  assert.deepEqual(built, ["a", "b", "c"]);

  built = [];
  draw(items([["b", 1], ["a", 5], ["c", 2]]));
  assert.deepEqual(built, ["a"]);
  assert.ok(container.children[0] === b && container.children[1] !== a && container.children[2] === c);

  // One that was away is built again: a new picture may have taken its name.
  built = [];
  draw(items([["b", 1]]));
  draw(items([["b", 1], ["c", 2]]));
  assert.deepEqual(built, ["c"]);
  assert.ok(container.children[0] === b && container.children[1] !== c);
});
