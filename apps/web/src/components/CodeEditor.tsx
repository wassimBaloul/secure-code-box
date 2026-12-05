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

export default function CodeEditor(props: { value: string; onChange: (value: string) => void }) {
  return (
    <Editor
      height="360px"
      language="python"
      theme="vs-dark"
      value={props.value}
      onChange={(value) => props.onChange(value ?? "")}
      loading="Chargement de l'éditeur…"
      options={{
        minimap: { enabled: false },
        fontSize: 14,
        scrollBeyondLastLine: false,
        automaticLayout: true,
        ariaLabel: "Code Python",
      }}
    />
  );
}
