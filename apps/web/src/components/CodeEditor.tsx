"use client";

// The editor is bundled with the application: nothing is fetched from a CDN.
// Only the editor core and the Python grammar are included.
import Editor, { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api";
import "monaco-editor/esm/vs/editor/edcore.main";
import "monaco-editor/esm/vs/basic-languages/python/python.contribution";

self.MonacoEnvironment = {
  getWorker: () =>
    new Worker(new URL("monaco-editor/esm/vs/editor/editor.worker.js", import.meta.url), {
      type: "module",
    }),
};
loader.config({ monaco });
monaco.editor.defineTheme("scb", {
  base: "vs-dark",
  inherit: true,
  rules: [],
  colors: {
    "editor.background": "#0f1623",
    "editorGutter.background": "#0f1623",
    "editor.lineHighlightBackground": "#151e2e",
    "editorLineNumber.foreground": "#4a5873",
    "editor.selectionBackground": "#26334a",
  },
});

export default function CodeEditor(props: { value: string; onChange: (value: string) => void }) {
  return (
    <Editor
      height="340px"
      language="python"
      theme="scb"
      value={props.value}
      onChange={(value) => props.onChange(value ?? "")}
      loading="Chargement de l'éditeur…"
      options={{
        minimap: { enabled: false },
        fontSize: 14,
        fontFamily: '"JetBrains Mono Variable", ui-monospace, monospace',
        padding: { top: 12 },
        scrollBeyondLastLine: false,
        automaticLayout: true,
        ariaLabel: "Code Python",
      }}
    />
  );
}
