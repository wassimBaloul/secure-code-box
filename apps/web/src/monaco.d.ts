declare module "monaco-editor/esm/vs/editor/edcore.main";
declare module "monaco-editor/esm/vs/basic-languages/python/python.contribution";

interface Window {
  MonacoEnvironment?: import("monaco-editor/esm/vs/editor/editor.api").Environment;
}
