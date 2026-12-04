import type { DesktopMacTextCorrectionInput } from "@t3tools/contracts";
import { Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import { type EditorState, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { MARKDOWN_SOURCE_MARK } from "~/composer-rich-text";

const WORD_END = /(?:^|[\s("“‘])([\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*)$/u;
const WORD_CHARACTER = /^[\p{L}\p{M}'’]$/u;
const COMMAND_LINE =
  /^\s*(?:[!>/~$]|\.{1,2}[/\\]|\w+=|(?:sudo|git|gh|cd|ls|cat|echo|grep|rg|find|curl|wget|npm|npx|pnpm|bun|yarn|node|python\d*|pip\d*|brew|make|docker|kubectl|ssh|scp|rsync|chmod|mkdir|rm|mv|cp|export|bash|zsh|sh)(?=\s|$))/i;
const SHELL_SYNTAX = /(?:^|\s)(?:--?\w|\|\|?|&&|[<>]{1,2}\s)|[;|]$/;
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/gm;
// Technical tokens are never prose typos: mixed case (worktree branch names,
// identifiers), inner digits, dots, slashes or hyphens.
const TECHNICAL_WORD = /(?:[a-z][A-Z]|\d|[./_@:-])|^\d|^v\d|[A-Z]{2,}[a-z]/;
const GIT_TERMS = new Set([
  "api",
  "apis",
  "arg",
  "args",
  "async",
  "autocomplete",
  "autocompletion",
  "autocorrect",
  "autocorrection",
  "await",
  "branch",
  "branches",
  "cfg",
  "changelog",
  "cherrypick",
  "cli",
  "codebase",
  "codebases",
  "codepoint",
  "config",
  "configs",
  "detached",
  "dev",
  "devcontainer",
  "diff",
  "diffs",
  "diffstat",
  "env",
  "eslint",
  "fastforward",
  "hardcoded",
  "hotfix",
  "http",
  "https",
  "idempotent",
  "json",
  "lint",
  "linter",
  "linters",
  "lints",
  "markdown",
  "memoize",
  "mergeable",
  "microservice",
  "middlewares",
  "mixin",
  "mixins",
  "monorepo",
  "namespaced",
  "param",
  "params",
  "plugin",
  "plugins",
  "png",
  "postfix",
  "prefetch",
  "prefix",
  "preloaded",
  "prettier",
  "prosemirror",
  "pullrequest",
  "rebase",
  "rebased",
  "rebasing",
  "rebuild",
  "rebuilds",
  "refactor",
  "refactoring",
  "reflog",
  "repo",
  "repos",
  "rollup",
  "runtime",
  "runtimes",
  "sdk",
  "sdks",
  "serializer",
  "serializers",
  "signoff",
  "socket",
  "sockets",
  "squash",
  "ssh",
  "stash",
  "stateful",
  "stateless",
  "stub",
  "stubs",
  "submodule",
  "substring",
  "svg",
  "thread",
  "threads",
  "tiptap",
  "token",
  "tokens",
  "toml",
  "toolchain",
  "transpile",
  "transpiled",
  "tsbuildinfo",
  "tuple",
  "tuples",
  "typedef",
  "typedefs",
  "unicode",
  "uninitialized",
  "unmount",
  "unmounted",
  "unpacked",
  "unstage",
  "unstaged",
  "unstyled",
  "untracked",
  "upstream",
  "util",
  "utils",
  "vars",
  "webpack",
  "webview",
  "webviews",
  "worker",
  "workers",
  "workflows",
  "worktree",
  "worktrees",
  "wysiwyg",
  "yaml",
  "yamls",
  "zsh",
  "zshrc",
]);

function isInsidePlainFence(source: string) {
  let opening: string | undefined;
  for (const [, marker, rest] of source.matchAll(FENCE)) {
    if (!marker) continue;
    if (!opening) opening = marker;
    else if (marker.startsWith(opening) && !rest?.trim()) opening = undefined;
  }
  return opening !== undefined;
}

function findWord(state: EditorState, boundary: number, typedFrom: number, plainText: boolean) {
  const { doc } = state;
  const $end = doc.resolve(boundary);
  if (!$end.parent.isTextblock || $end.parent.type.spec.code) return null;
  const lineStart = $end.start();
  // Stay conservative when we can't see the start of the line or the entire token.
  if (
    boundary - lineStart > 512 ||
    /^\s*\//.test(doc.textBetween(0, Math.min(24, doc.content.size)))
  )
    return null;
  const prefix = doc.textBetween(lineStart, boundary, "\n", "\uFFFC");
  const line = prefix.slice(prefix.lastIndexOf("\n") + 1);
  const match = WORD_END.exec(line);
  const word = match?.[1];
  if (
    !word ||
    word.length < 2 ||
    word.length > 40 ||
    COMMAND_LINE.test(line) ||
    SHELL_SYNTAX.test(line) ||
    // Technical tokens and known git/dev terms are never offered as typos.
    TECHNICAL_WORD.test(word) ||
    GIT_TERMS.has(word.toLowerCase())
  )
    return null;
  const from = boundary - word.length;
  if (from !== typedFrom || (line.match(/`/g)?.length ?? 0) % 2 !== 0) return null;
  // In plain mode fences and indented code lack code marks. Only scan a bounded prefix.
  if (
    plainText &&
    (/^(?: {4}|\t)/.test(line) ||
      boundary > 4096 ||
      isInsidePlainFence(doc.textBetween(0, boundary, "\n", "\uFFFC")))
  )
    return null;
  const after =
    boundary < $end.end()
      ? doc.textBetween(boundary + 1, Math.min(boundary + 2, $end.end()), "\n", "\uFFFC")
      : "";
  if (after && !/^\s$/u.test(after)) return null;
  const node = doc.resolve(from).nodeAfter;
  if (
    !node?.isText ||
    !node.text?.startsWith(word) ||
    node.marks.some(
      (mark) =>
        mark.type.spec.code || mark.type.name === MARKDOWN_SOURCE_MARK || mark.type.name === "link",
    )
  )
    return null;
  const nearby = line.slice(line.lastIndexOf("\uFFFC") + 1);
  const text = nearby.length < 160 ? nearby : nearby.slice(-159).replace(/^\S*\s*/u, "");
  return { from, word, marks: node.marks, input: { text: text + " ", wordLength: word.length } };
}

const ghost = new PluginKey<string>("composer-word-completion");

export const ComposerSpellingAutocorrection = Extension.create<{
  correct: (input: DesktopMacTextCorrectionInput) => Promise<string | null>;
  plainText: boolean;
}>({
  name: "composer-spelling-autocorrection",
  addProseMirrorPlugins() {
    const { correct, plainText } = this.options;
    return [
      new Plugin<string>({
        key: ghost,
        state: {
          init: () => "",
          apply: (tr, value) =>
            tr.getMeta(ghost) ?? (tr.docChanged || tr.selectionSet ? "" : value),
        },
        props: {
          decorations(state) {
            const suffix = ghost.getState(state);
            if (!suffix) return null;
            return DecorationSet.create(state.doc, [
              Decoration.widget(
                state.selection.from,
                (view) => {
                  const span = view.dom.ownerDocument.createElement("span");
                  span.className = "pointer-events-none select-none text-muted-foreground";
                  span.setAttribute("aria-hidden", "true");
                  span.textContent = suffix;
                  return span;
                },
                { side: 1, key: suffix, ignoreSelection: true },
              ),
            ]);
          },
        },
        view: (view) => installCorrection(view, correct, plainText),
      }),
    ];
  },
});

function installCorrection(
  view: EditorView,
  correct: (input: DesktopMacTextCorrectionInput) => Promise<string | null>,
  plainText: boolean,
) {
  const { dom } = view;
  const ownerDocument = dom.ownerDocument;
  let intent: { state: EditorState; text: string } | undefined;
  let typed: { from: number; to: number } | undefined;
  let revision = 0;
  let pending = false;

  let timer: ReturnType<typeof setTimeout> | undefined;
  const invalidate = () => {
    clearTimeout(timer);
    ++revision;
    intent = undefined;
  };
  const reset = () => {
    invalidate();
    typed = undefined;
    if (!view.isDestroyed && ghost.getState(view.state))
      view.dispatch(view.state.tr.setMeta(ghost, ""));
  };
  const beforeInput = (event: InputEvent) => {
    invalidate();
    if (
      event.isTrusted &&
      event.inputType === "insertText" &&
      !event.isComposing &&
      !view.composing &&
      event.data &&
      view.state.selection instanceof TextSelection &&
      view.state.selection.empty
    ) {
      intent = { state: view.state, text: event.data };
    } else {
      typed = undefined;
    }
  };

  dom.addEventListener("beforeinput", beforeInput, true);
  const keydown = (event: KeyboardEvent) => {
    invalidate();
    const suffix = ghost.getState(view.state);
    if (
      !suffix ||
      view.composing ||
      event.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey ||
      dom.hasAttribute("aria-activedescendant")
    )
      return;
    if (event.key !== "Tab" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    view.dispatch(
      event.key === "Tab" ? view.state.tr.insertText(suffix) : view.state.tr.setMeta(ghost, ""),
    );
  };
  dom.addEventListener("keydown", keydown, true);
  const resetEvents = ["compositionstart", "compositionend", "paste", "cut", "drop", "blur"];
  for (const event of resetEvents) dom.addEventListener(event, reset, true);
  ownerDocument.addEventListener("pointerdown", reset, true);
  ownerDocument.addEventListener("submit", reset, true);

  return {
    update(view: EditorView, previous: EditorState) {
      const state = view.state;
      if (state.doc === previous.doc && state.selection.eq(previous.selection)) return;
      const direct = intent;
      invalidate();
      const at = previous.selection.from;
      const text = direct?.text;
      const wordStart = typed?.to === at ? typed.from : at;
      typed = undefined;
      if (
        !text ||
        direct.state.doc !== previous.doc ||
        !direct.state.selection.eq(previous.selection) ||
        !state.selection.empty ||
        state.selection.from !== at + text.length ||
        state.doc.content.size !== previous.doc.content.size + text.length ||
        state.doc.textBetween(at, at + text.length) !== text
      )
        return;
      if (WORD_CHARACTER.test(text)) {
        typed = { from: wordStart, to: state.selection.from };
        const end = state.selection.$from;
        if (end.pos === end.end() && end.pos - wordStart >= 3) {
          const ticket = revision;
          timer = setTimeout(async () => {
            if (view.isDestroyed || !view.hasFocus() || !view.editable || view.composing) return;
            const target = findWord(state, end.pos, wordStart, plainText);
            if (!target) return;
            const match = await correct({ ...target.input, complete: true }).catch(() => null);
            if (
              ticket === revision &&
              !view.isDestroyed &&
              view.editable &&
              view.hasFocus() &&
              !view.composing &&
              !dom.hasAttribute("aria-activedescendant") &&
              match?.startsWith(target.word) &&
              match.length > target.word.length
            ) {
              view.dispatch(view.state.tr.setMeta(ghost, match.slice(target.word.length)));
            }
          }, 120);
        }
        return;
      }
      if (text !== " " || pending || wordStart === at || view.composing) return;
      const target = findWord(state, at, wordStart, plainText);
      if (!target) return;
      const ticket = revision;
      pending = true;
      void correct(target.input)
        .then((replacement) => {
          if (
            !replacement ||
            revision !== ticket ||
            view.isDestroyed ||
            !view.editable ||
            view.composing ||
            !view.hasFocus()
          )
            return;
          const current = view.state;
          if (
            current.doc !== state.doc ||
            !current.selection.eq(state.selection) ||
            current.doc.textBetween(target.from, at) !== target.word
          )
            return;
          const tr = current.tr.replaceWith(
            target.from,
            at,
            current.schema.text(replacement, target.marks),
          );
          if (current.storedMarks) tr.setStoredMarks(current.storedMarks);
          view.dispatch(closeHistory(tr));
        })
        .catch(() => {
          // Missing or failing native correction leaves direct input untouched.
        })
        .finally(() => {
          pending = false;
        });
    },
    destroy() {
      invalidate();
      dom.removeEventListener("beforeinput", beforeInput, true);
      dom.removeEventListener("keydown", keydown, true);
      for (const event of resetEvents) dom.removeEventListener(event, reset, true);
      ownerDocument.removeEventListener("pointerdown", reset, true);
      ownerDocument.removeEventListener("submit", reset, true);
    },
  };
}
