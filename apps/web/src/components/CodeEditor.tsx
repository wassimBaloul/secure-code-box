"use client";

import Editor, { loader } from "@monaco-editor/react";

loader.config({ paths: { vs: "/monaco/vs" } });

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
