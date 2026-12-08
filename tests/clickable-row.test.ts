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

function matchesSimple(el: FakeElement, part: string): boolean {
  const trimmed = part.trim();
  if (!trimmed) return false;
  if (trimmed === ":disabled") return el.disabled;
  let rest = trimmed;
  if (!rest.startsWith("[")) {
    const bracket = rest.indexOf("[");
    const tag = (bracket === -1 ? rest : rest.slice(0, bracket)).toUpperCase();
    if (el.tagName !== tag) return false;
    rest = bracket === -1 ? "" : rest.slice(bracket);
  }
  while (rest.startsWith("[")) {
    const end = rest.indexOf("]");
    if (end === -1) return false;
    const expr = rest.slice(1, end);
    const eq = expr.indexOf("=");
    if (eq === -1) {
      if (!el.hasAttribute(expr)) return false;
    } else {
      const attr = expr.slice(0, eq);
      const val = expr.slice(eq + 1).replace(/^"|"$/g, "");
      if (el.getAttribute(attr) !== val) return false;
    }
    rest = rest.slice(end + 1);
  }
  return rest === "";
}

function matchesSelector(el: FakeElement, selector: string): boolean {
  return selector.split(",").some((part) => matchesSimple(el, part));
}

class FakeElement implements FakeNode {
  nodeType = NODE_ELEMENT;
  tagName: string;
  attrs: Record<string, string>;
  childNodes: FakeNode[];
  parentElement: FakeElement | null = null;
  cursor: string;
  visible: boolean;
  disabled: boolean;
  tabIndex: number;
  type?: string;
  value?: string;
  labels?: FakeElement[];
  shadowRoot: null = null;
  private root: FakeRoot;

  constructor(
    tagName: string,
    attrs: Record<string, string>,
    children: Array<FakeNode | string>,
    opts: { cursor?: string; visible?: boolean; disabled?: boolean; type?: string; value?: string },
    root: FakeRoot,
  ) {
    this.tagName = tagName.toUpperCase();
    this.attrs = attrs;
    this.cursor = opts.cursor ?? "auto";
    this.visible = opts.visible ?? true;
    this.disabled = opts.disabled ?? false;
    this.type = opts.type;
    this.value = opts.value;
    this.tabIndex = "tabindex" in attrs ? Number(attrs.tabindex) : -1;
    this.root = root;
    this.childNodes = children.map((child) => {
      if (typeof child === "string") return { nodeType: NODE_TEXT, textContent: child };
      if (child instanceof FakeElement) child.parentElement = this;
      return child;
    });
  }

  getAttribute(name: string): string | null {
    return name in this.attrs ? this.attrs[name] : null;
  }

  hasAttribute(name: string): boolean {
    return name in this.attrs;
  }

  matches(selector: string): boolean {
    return matchesSelector(this, selector);
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement) => {
      for (const child of node.childNodes) {
        if (child instanceof FakeElement) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  checkVisibility(): boolean {
    return this.visible;
  }

  getRootNode(): FakeRoot {
    return this.root;
  }
}

function loadElements() {
  const constantsSrc = readFileSync(join(ROOT, "assets/snapshot/constants.js"), "utf8");
  const elementsSrc = readFileSync(join(ROOT, "assets/snapshot/elements.js"), "utf8");
  const context = {
    Node: { TEXT_NODE: NODE_TEXT, ELEMENT_NODE: NODE_ELEMENT },
    Element: FakeElement,
    getComputedStyle: (el: FakeElement) => ({ cursor: el.cursor }),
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
      closestDeep: (el: FakeElement, selector: string) => FakeElement | null;
      flatParent: (el: FakeElement) => FakeElement | null;
      flatChildren: (el: FakeElement) => FakeNode[];
    },
  ) => {
    isClickable: (element: FakeElement) => boolean;
    targetRole: (element: FakeElement) => string | null;
  };

  const constants = makeConstants();
  return makeElements(constants, {
    closestDeep: (el, selector) => el.closest(selector),
    flatParent: (el) => el.parentElement,
    flatChildren: (el) => el.childNodes,
  });
}

function createTree() {
  const ids: Record<string, FakeElement> = {};
  const root: FakeRoot = { getElementById: (id) => ids[id] ?? null };
  function el(
    tagName: string,
    attrs: Record<string, string> = {},
    children: Array<FakeNode | string> = [],
    opts: { cursor?: string; visible?: boolean; disabled?: boolean; type?: string; value?: string } = {},
  ): FakeElement {
    const element = new FakeElement(tagName, attrs, children, opts, root);
    if (attrs.id) ids[attrs.id] = element;
    return element;
  }
  return { el };
}

const { isClickable, targetRole } = loadElements();

describe("clickable table rows", () => {
  test("never marks TABLE, THEAD, TBODY, TFOOT or ARIA table containers as clickable", () => {
    const { el } = createTree();
    const cell = el("td", {}, ["Row 1"], { cursor: "pointer" });
    const row = el("tr", {}, [cell], { cursor: "pointer" });
    const tbody = el("tbody", { onclick: "go()" }, [row], { cursor: "pointer" });
    const thead = el("thead", { onclick: "sort()" }, [el("tr", {}, [el("th", {}, ["Name"])])], { cursor: "pointer" });
    const tfoot = el("tfoot", { onclick: "foot()" }, [el("tr", {}, [el("td", {}, ["Total"])])], { cursor: "pointer" });
    const table = el("table", { onclick: "tbl()" }, [thead, tbody, tfoot], { cursor: "pointer" });

    expect(isClickable(table)).toBe(false);
    expect(isClickable(thead)).toBe(false);
    expect(isClickable(tbody)).toBe(false);
    expect(isClickable(tfoot)).toBe(false);

    const rowgroup = el("div", { role: "rowgroup", onclick: "rg()" }, ["Group"], { cursor: "pointer" });
    const grid = el("div", { role: "grid", onclick: "g()" }, [rowgroup], {
      cursor: "pointer",
    });
    const ariaTable = el("div", { role: "table", onclick: "t()" }, ["content"], { cursor: "pointer" });
    expect(isClickable(grid)).toBe(false);
    expect(isClickable(rowgroup)).toBe(false);
    expect(isClickable(ariaTable)).toBe(false);
  });

  test("marks data rows with http(s) title, data-href, data-url, or data-link as clickable", () => {
    const { el } = createTree();
    const httpRow = el("tr", { title: "http://example.com/edit/144/" }, [el("td", {}, ["color"])]);
    const httpsRow = el("tr", { title: "  HTTPS://example.com/item/2 " }, [el("td", {}, ["size"])]);
    const nonUrlTitleRow = el("tr", { title: "Details about item" }, [el("td", {}, ["price"])]);
    const dataHrefRow = el("tr", { "data-href": "/items/1" }, [el("td", {}, ["Item 1"])]);
    const dataUrlRow = el("tr", { "data-url": "/items/2" }, [el("td", {}, ["Item 2"])]);
    const dataLinkRow = el("tr", { "data-link": "/items/3" }, [el("td", {}, ["Item 3"])]);
    const blankAttrRow = el("tr", { "data-href": "   " }, [el("td", {}, ["Blank"])]);
    el("tbody", {}, [httpRow, httpsRow, nonUrlTitleRow, dataHrefRow, dataUrlRow, dataLinkRow, blankAttrRow]);

    expect(targetRole(httpRow)).toBe("clickable");
    expect(targetRole(httpsRow)).toBe("clickable");
    expect(targetRole(nonUrlTitleRow)).toBeNull();
    expect(targetRole(dataHrefRow)).toBe("clickable");
    expect(targetRole(dataUrlRow)).toBe("clickable");
    expect(targetRole(dataLinkRow)).toBe("clickable");
    expect(targetRole(blankAttrRow)).toBeNull();
  });

  test("allows cursor: pointer inherited from table or tbody for data rows, excluding thead/tfoot/th-only rows", () => {
    const { el } = createTree();
    const headerRow = el("tr", {}, [el("th", {}, ["Attribute"], { cursor: "pointer" })], { cursor: "pointer" });
    const thead = el("thead", {}, [headerRow], { cursor: "pointer" });
    const dataCell = el("td", {}, ["sku"], { cursor: "pointer" });
    const dataRow = el("tr", {}, [dataCell], { cursor: "pointer" });
    const tbody = el("tbody", {}, [dataRow], { cursor: "pointer" });
    const tfootRow = el("tr", {}, [el("td", {}, ["Footer"], { cursor: "pointer" })], { cursor: "pointer" });
    const tfoot = el("tfoot", {}, [tfootRow], { cursor: "pointer" });
    const thOnlyInBody = el("tr", {}, [el("th", {}, ["Group"], { cursor: "pointer" })], { cursor: "pointer" });
    tbody.childNodes.push(thOnlyInBody);
    thOnlyInBody.parentElement = tbody;
    const table = el("table", {}, [thead, tbody, tfoot], { cursor: "pointer" });
    el("body", {}, [table], { cursor: "auto" });

    expect(targetRole(dataRow)).toBe("clickable");
    expect(targetRole(dataCell)).toBeNull();
    expect(targetRole(headerRow)).toBeNull();
    expect(targetRole(tfootRow)).toBeNull();
    expect(targetRole(thOnlyInBody)).toBeNull();
  });

  test("aggregates per-td cursor: pointer into 1 clickable row action, but ignores partial td pointers", () => {
    const { el } = createTree();
    const c1 = el("td", {}, ["A"], { cursor: "pointer" });
    const c2 = el("td", {}, ["B"], { cursor: "pointer" });
    const hiddenCell = el("td", {}, ["Hidden"], { cursor: "auto", visible: false });
    const allPointerRow = el("tr", {}, [c1, c2, hiddenCell], { cursor: "auto" });

    const p1 = el("td", {}, ["Click"], { cursor: "pointer" });
    const p2 = el("td", {}, ["Plain"], { cursor: "auto" });
    const partialRow = el("tr", {}, [p1, p2], { cursor: "auto" });

    const tbody = el("tbody", {}, [allPointerRow, partialRow], { cursor: "auto" });
    const table = el("table", {}, [tbody], { cursor: "auto" });
    el("body", {}, [table], { cursor: "auto" });

    expect(targetRole(allPointerRow)).toBe("clickable");
    expect(isClickable(c1)).toBe(false);
    expect(isClickable(c2)).toBe(false);

    expect(targetRole(partialRow)).toBeNull();
    expect(targetRole(p1)).toBe("clickable");
    expect(targetRole(p2)).toBeNull();
  });

  test("does not expose plain non-clickable rows or rows exposed to external body pointer inheritance", () => {
    const { el } = createTree();
    const plainCell = el("td", {}, ["Normal"]);
    const plainRow = el("tr", {}, [plainCell]);
    const plainTable = el("table", {}, [el("tbody", {}, [plainRow])]);
    el("body", {}, [plainTable], { cursor: "auto" });
    expect(targetRole(plainRow)).toBeNull();
    expect(targetRole(plainCell)).toBeNull();

    const bodyInheritedCell = el("td", {}, ["Inherited"], { cursor: "pointer" });
    const bodyInheritedRow = el("tr", {}, [bodyInheritedCell], { cursor: "pointer" });
    const bodyInheritedTbody = el("tbody", {}, [bodyInheritedRow], { cursor: "pointer" });
    const bodyInheritedTable = el("table", {}, [bodyInheritedTbody], { cursor: "pointer" });
    el("body", {}, [bodyInheritedTable], { cursor: "pointer" });
    expect(targetRole(bodyInheritedRow)).toBeNull();
    expect(targetRole(bodyInheritedCell)).toBeNull();
  });

  test("keeps Option 2.A guard: does not expose rows containing interactive elements", () => {
    const { el } = createTree();
    const rowWithLink = el("tr", { title: "http://example.com/1" }, [
      el("td", {}, [el("a", { href: "/edit/1" }, ["Edit"])]),
    ]);
    const rowWithCheckbox = el("tr", { "data-href": "/item/2" }, [
      el("td", {}, [el("input", {}, [], { type: "checkbox" })]),
      el("td", {}, ["Item 2"]),
    ]);
    const rowWithButton = el("tr", {}, [el("td", {}, [el("button", {}, ["Open"])])], { cursor: "pointer" });
    el("tbody", {}, [rowWithLink, rowWithCheckbox, rowWithButton]);

    expect(targetRole(rowWithLink)).toBeNull();
    expect(targetRole(rowWithCheckbox)).toBeNull();
    expect(targetRole(rowWithButton)).toBeNull();
  });

  test("supports ARIA role=table / role=row / role=cell and excludes columnheader-only rows", () => {
    const { el } = createTree();
    const ariaHeaderRow = el(
      "div",
      { role: "row" },
      [el("div", { role: "columnheader" }, ["Name"], { cursor: "pointer" })],
      {
        cursor: "pointer",
      },
    );
    const ariaDataCell = el("div", { role: "cell" }, ["Alice"], { cursor: "pointer" });
    const ariaDataRow = el("div", { role: "row" }, [ariaDataCell], { cursor: "pointer" });
    const rowgroup = el("div", { role: "rowgroup" }, [ariaHeaderRow, ariaDataRow], { cursor: "pointer" });
    const ariaTable = el("div", { role: "table" }, [rowgroup], { cursor: "pointer" });
    el("body", {}, [ariaTable], { cursor: "auto" });

    expect(targetRole(ariaHeaderRow)).toBeNull();
    expect(targetRole(ariaDataRow)).toBe("clickable");
    expect(targetRole(ariaDataCell)).toBeNull();
  });

  test("handles nested tables without leaking outer tbody into inner thead or vice versa", () => {
    const { el } = createTree();
    const innerHeaderRow = el("tr", {}, [el("th", {}, ["Inner Col"], { cursor: "pointer" })], { cursor: "pointer" });
    const innerDataCell = el("td", {}, ["Inner Value"], { cursor: "pointer" });
    const innerDataRow = el("tr", {}, [innerDataCell], { cursor: "pointer" });
    const innerTable = el(
      "table",
      {},
      [
        el("thead", {}, [innerHeaderRow], { cursor: "pointer" }),
        el("tbody", {}, [innerDataRow], { cursor: "pointer" }),
      ],
      { cursor: "pointer" },
    );
    const outerCell = el("td", {}, [innerTable]);
    const outerRow = el("tr", {}, [outerCell]);
    const outerTable = el("table", {}, [el("tbody", {}, [outerRow])]);
    el("body", {}, [outerTable], { cursor: "auto" });

    expect(targetRole(innerHeaderRow)).toBeNull();
    expect(targetRole(innerDataRow)).toBe("clickable");
    expect(targetRole(innerDataCell)).toBeNull();
    expect(targetRole(outerRow)).toBeNull();
  });

  test("exposes mixed <th scope='row'> + <td> data rows as clickable", () => {
    const { el } = createTree();
    const mixedRow = el("tr", { "data-href": "/items/row-th" }, [
      el("th", { scope: "row" }, ["Row Heading"]),
      el("td", {}, ["Row Value"]),
    ]);
    el("tbody", {}, [mixedRow]);

    expect(targetRole(mixedRow)).toBe("clickable");
  });

  test("does not double-expose ARIA grid rows containing role=gridcell", () => {
    const { el } = createTree();
    const gridCell = el("div", { role: "gridcell" }, ["Cell 1"], { cursor: "pointer" });
    const gridRow = el("div", { role: "row", "data-href": "/grid/1" }, [gridCell], { cursor: "pointer" });
    const rowgroup = el("div", { role: "rowgroup" }, [gridRow], { cursor: "pointer" });
    const grid = el("div", { role: "grid" }, [rowgroup], { cursor: "pointer" });
    el("body", {}, [grid], { cursor: "auto" });

    expect(targetRole(gridRow)).toBeNull();
    expect(targetRole(gridCell)).toBe("gridcell");
  });

  test("preserves backward compatibility for thead rows with explicit onclick", () => {
    const { el } = createTree();
    const theadOnclickRow = el("tr", { onclick: "sortBy()" }, [el("th", {}, ["Sortable Header"])]);
    el("table", {}, [el("thead", {}, [theadOnclickRow])]);

    expect(targetRole(theadOnclickRow)).toBe("clickable");
  });
});
