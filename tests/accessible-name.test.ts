import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, test } from "vitest";
import { ROOT } from "./helpers.ts";

const NODE_TEXT = 3;
const NODE_ELEMENT = 1;

interface FakeNode {
  nodeType: number;
  textContent?: string;
}

interface FakeRoot {
  getElementById: (id: string) => FakeElement | null;
}

interface FakeElement extends FakeNode {
  tagName: string;
  childNodes: FakeNode[];
  type?: string;
  value?: string;
  labels?: FakeElement[];
  getAttribute: (name: string) => string | null;
  getRootNode: () => FakeRoot;
}

function loadAccessibleName(): (element: FakeElement | null) => string {
  const constantsSrc = readFileSync(join(ROOT, "assets/snapshot/constants.js"), "utf8");
  const elementsSrc = readFileSync(join(ROOT, "assets/snapshot/elements.js"), "utf8");
  const context = {
    Node: { TEXT_NODE: NODE_TEXT, ELEMENT_NODE: NODE_ELEMENT },
    Set,
    String,
    Number,
    Boolean,
    Object,
    Array,
    Math,
  };
  const makeConstants = runInNewContext(constantsSrc, context) as () => Record<string, unknown>;
  const makeElements = runInNewContext(elementsSrc, context) as (
    constants: Record<string, unknown>,
    dom: {
      closestDeep: () => null;
      flatParent: () => null;
      flatChildren: (element: FakeElement) => FakeNode[];
    },
  ) => { accessibleName: (element: FakeElement | null) => string };

  const constants = makeConstants();
  const { accessibleName } = makeElements(constants, {
    closestDeep: () => null,
    flatParent: () => null,
    flatChildren: (element) => element.childNodes,
  });
  return accessibleName;
}

function text(content: string): FakeNode {
  return { nodeType: NODE_TEXT, textContent: content };
}

function createTree(ids: Record<string, FakeElement> = {}) {
  const root: FakeRoot = {
    getElementById: (id) => ids[id] ?? null,
  };

  function el(
    tagName: string,
    attrs: Record<string, string> = {},
    children: Array<FakeNode | string> = [],
    props: { type?: string; value?: string; labels?: FakeElement[] } = {},
  ): FakeElement {
    const element: FakeElement = {
      nodeType: NODE_ELEMENT,
      tagName: tagName.toUpperCase(),
      childNodes: children.map((child) => (typeof child === "string" ? text(child) : child)),
      type: props.type,
      value: props.value,
      labels: props.labels,
      getAttribute: (name) => (name in attrs ? attrs[name] : null),
      getRootNode: () => root,
    };
    if (attrs.id) {
      ids[attrs.id] = element;
    }
    return element;
  }

  return { el };
}

const accessibleName = loadAccessibleName();

describe("accessibleName", () => {
  test("returns empty string directly for SCRIPT, STYLE, NOSCRIPT, and TEMPLATE", () => {
    const { el } = createTree();
    for (const tag of ["script", "style", "noscript", "template"]) {
      const node = el(tag, {}, ["console.log('secret');"]);
      expect(accessibleName(node)).toBe("");
    }
  });

  test("excludes direct SCRIPT, STYLE, NOSCRIPT, and TEMPLATE children from labels", () => {
    const { el } = createTree();
    const tab = el("a", { role: "tab", href: "#history" }, [
      el("span", {}, ["Comments History"]),
      el("script", {}, ["window.initTab('secret_inline_js');"]),
      el("style", {}, [".tab { color: red; }"]),
      el("noscript", {}, ["Enable JavaScript"]),
      el("template", {}, [el("span", {}, ["Template Payload"])]),
    ]);
    expect(accessibleName(tab)).toBe("Comments History");
  });

  test("excludes nested non-content tags inside child containers while keeping sibling text", () => {
    const { el } = createTree();
    const button = el("button", { type: "button" }, [
      el("div", {}, [
        el("span", {}, ["Save"]),
        el("script", {}, ["alert('nested_script')"]),
        el("style", {}, [".btn { display: block; }"]),
        el("noscript", {}, ["No JS fallback"]),
        el("template", {}, ["Hidden template"]),
        el("span", {}, ["Order"]),
      ]),
    ]);
    expect(accessibleName(button)).toBe("Save Order");
  });

  test("excludes non-content tags between text nodes without extra whitespace", () => {
    const { el } = createTree();
    const button = el("button", { type: "button" }, [
      "Add",
      el("script", {}, ["doSomething()"]),
      el("style", {}, ["body {}"]),
      "to Cart",
    ]);
    expect(accessibleName(button)).toBe("Add to Cart");
  });

  test("excludes non-content tags referenced directly or indirectly by aria-labelledby", () => {
    const { el } = createTree();
    el("script", { id: "bad-script" }, ["secretScript()"]);
    el("style", { id: "bad-style" }, [".hidden { color: blue; }"]);
    el("noscript", { id: "bad-noscript" }, ["noscript text"]);
    el("template", { id: "bad-template" }, ["template text"]);
    el("span", { id: "good-label" }, ["Customer", el("script", {}, ["ignored()"]), "Notes"]);

    const withMixedRefs = el("button", {
      "aria-labelledby": "bad-script bad-style good-label bad-noscript bad-template",
    });
    expect(accessibleName(withMixedRefs)).toBe("Customer Notes");

    const onlyBadRef = el("button", {
      "aria-labelledby": "bad-script bad-style",
      title: "Fallback Title",
    });
    expect(accessibleName(onlyBadRef)).toBe("Fallback Title");
  });

  test("preserves existing label computation for text, aria-label, alt, title, placeholder, submit value, and aria-hidden", () => {
    const { el } = createTree();
    expect(accessibleName(el("button", { "aria-label": "Close dialog" }, ["X", el("script", {}, ["x()"])]))).toBe(
      "Close dialog",
    );
    expect(accessibleName(el("img", { alt: "Product photo" }))).toBe("Product photo");
    expect(accessibleName(el("input", { title: "Search query", placeholder: "Type here" }))).toBe("Search query");
    expect(accessibleName(el("input", { placeholder: "Order notes" }))).toBe("Order notes");
    expect(accessibleName(el("input", {}, [], { type: "submit", value: "Submit Order" }))).toBe("Submit Order");
    expect(
      accessibleName(el("button", {}, [el("span", { "aria-hidden": "true" }, ["Icon"]), el("span", {}, ["Delete"])])),
    ).toBe("Delete");
  });
});
