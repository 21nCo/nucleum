<script module lang="ts">
  const languages = [
    { label: "ABAP", value: "abap" },
    { label: "Apache", value: "apache" },
    { label: "Bash", value: "bash" },
    { label: "C", value: "c" },
    { label: "C#", value: "csharp" },
    { label: "C++", value: "cpp" },
    { label: "CSS", value: "css" },
    { label: "Diff", value: "diff" },
    { label: "Docker", value: "dockerfile" },
    { label: "Go", value: "go" },
    { label: "GraphQL", value: "graphql" },
    { label: "HTML", value: "html" },
    { label: "HTTP", value: "http" },
    { label: "INI", value: "ini" },
    { label: "Java", value: "java" },
    { label: "JavaScript", value: "javascript" },
    { label: "JSON", value: "json" },
    { label: "Kotlin", value: "kotlin" },
    { label: "Less", value: "less" },
    { label: "Lua", value: "lua" },
    { label: "Makefile", value: "makefile" },
    { label: "Markdown", value: "markdown" },
    { label: "Nginx", value: "nginx" },
    { label: "Objective-C", value: "objectivec" },
    { label: "PHP", value: "php" },
    { label: "Plain Text", value: "plaintext" },
    { label: "PowerShell", value: "powershell" },
    { label: "Python", value: "python" },
    { label: "R", value: "r" },
    { label: "Ruby", value: "ruby" },
    { label: "Rust", value: "rust" },
    { label: "SCSS", value: "scss" },
    { label: "Shell", value: "shell" },
    { label: "SQL", value: "sql" },
    { label: "Swift", value: "swift" },
    { label: "TypeScript", value: "typescript" },
    { label: "XML", value: "xml" },
    { label: "YAML", value: "yaml" }
  ];
</script>

<script lang="ts">
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import TextArea from "@21n/ui/elements/input/TextArea.svelte";
  import { onMount, tick } from "svelte";
  import { canonicalLanguage, getReadyHighlighter, loadHighlighter } from "./code-block-highlighter";
  import type { ICodeBlockBody } from "@nucleum/features/memory/markdown/md.type";
  import DropDown from "@21n/ui/elements/dropdown/DropDown.svelte";
  import { InputStyle } from "@21n/ui/elements/input/input.type";
  import { Size } from "@21n/ui/elements/size.enum";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { copyToClipboard } from "@21n/shared-utils/clipboard";
  import { ButtonStyle, ButtonVariant } from "@21n/ui/elements/button/button.type";
  import type { MdStoreType } from "@nucleum/features/memory/markdown/markdown.store";
  import { hoverable } from "@21n/ui/actions/hover.action";

  let {
    mdStore,
    body,
    onUpdate = undefined,
    onDelete = undefined
  }: {
    mdStore: MdStoreType;
    body: ICodeBlockBody;
    onUpdate?: ((event: CustomEvent<any>) => void) | undefined;
    onDelete?: (() => void) | undefined;
  } = $props();

  let language = $state(body?.language ?? "javascript");
  let code = $state(body?.text ?? "");
  let highlighted = $state<string>();
  const readOnly = $derived($mdStore.params?.isReadOnly);
  const displayCode = $derived(readOnly ? code : code || "Click to edit code...");
  let textareaElement: HTMLTextAreaElement;
  let containerElement: HTMLDivElement;
  let isHovering = $state(false);
  let isEditing = $state(false);
  let containerHeight = $state("auto");

  onMount(updateContainerHeight);

  function handleLanguageChange() {
    onUpdate?.(new CustomEvent("update", { detail: { language } }));
  }

  function handleCodeChange() {
    onUpdate?.(new CustomEvent("update", { detail: { text: code } }));
  }

  function handleFocus() {
    updateContainerHeight();
    isEditing = true;
  }

  function handleBlur() {
    isEditing = false;
  }

  function updateContainerHeight() {
    if (containerElement) {
      const currentHeight = containerElement.offsetHeight;
      if (currentHeight > 0) {
        containerHeight = currentHeight + "px";
      }
    }
  }

  function autoResize() {
    if (textareaElement) {
      textareaElement.style.height = "auto";
      const newHeight = Math.max(300, textareaElement.scrollHeight);
      textareaElement.style.height = newHeight + "px";
      containerHeight = newHeight + "px";
    }
  }

  function handleCopyCode() {
    copyToClipboard(code ?? "");
  }

  function handleDeleteCode() {
    onDelete?.();
  }

  $effect(() => {
    const grammar = canonicalLanguage(language || "plaintext");
    const source = String(displayCode);
    highlighted = undefined;
    if (isEditing) return;
    let current = true;
    const ready = getReadyHighlighter(grammar);
    function applyResult(highlighter: ReturnType<typeof getReadyHighlighter>) {
      if (!current || !highlighter) return;
      highlighted = highlighter.highlight(source, {
        language: grammar,
        ignoreIllegals: true
      }).value;
    }
    applyResult(ready);
    async function applyHighlight() {
      try {
        const highlighter = await loadHighlighter(grammar, source);
        if (highlighter !== ready) applyResult(highlighter);
      } catch {
        if (current && !navigator.onLine) {
          window.addEventListener("online", applyHighlight, { once: true });
        }
      }
    }
    void applyHighlight();
    return () => {
      current = false;
      window.removeEventListener("online", applyHighlight);
    };
  });
</script>

{#snippet codeText()}
  {#if highlighted === undefined}
    {displayCode}
  {:else}
    {@html highlighted}
  {/if}
{/snippet}

<div
  class="flex flex-col gap-3 w-full p-2 border border-brs3 rounded-md bg-[#1e1e1e]"
  use:hoverable={{
    onHover: (e) => {
      isHovering = e;
    }
  }}
>
  {#if readOnly}
    <span class="text-fgs3 text-b3 px-3">
      {languages.find((l) => l.value === language)?.label ?? "Code"}
    </span>
  {:else}
    <div class="flex items-center gap-3 justify-between w-full h-8">
      <div class="w-32 text-fgs3 px-3">
        <DropDown
          items={languages}
          style={InputStyle.PLAIN}
          size={Size.sm}
          popoverWidth="w-60"
          bind:value={language}
          onSelect={handleLanguageChange}
        />
      </div>
      {#if isHovering}
        <div class="flex gap-2 items-center text-fgs3">
          <Button
            icon="copy"
            size={Size.sm}
            tooltip="Copy code"
            style={ButtonStyle.OUTLINED}
            onclick={handleCopyCode}
          />
          <Button
            icon="trash"
            size={Size.sm}
            type={ButtonVariant.DANGER}
            style={ButtonStyle.OUTLINED}
            tooltip="Delete block"
            onclick={handleDeleteCode}
          />
        </div>
      {/if}
    </div>
  {/if}

  <div
    bind:this={containerElement}
    class="relative rounded-md overflow-hidden code-container"
    style="min-height: 300px; height: {containerHeight};"
  >
    {#if readOnly}
      <pre class="hljs m-0 p-4 text-sm font-mono leading-relaxed overflow-x-auto h-full"><code
        class="language-{language || 'plaintext'}"
      >{@render codeText()}</code></pre>
    {:else if isEditing}
      <TextArea
        bind:ref={textareaElement}
        bind:value={code}
        nativeAttributes={{
          oninput: () => {
            handleCodeChange();
            autoResize();
          },
          onfocus: handleFocus,
          onblur: handleBlur,
          class: "bg-[#1e1e1e] text-[#d4d4d4] p-4 text-sm font-mono leading-relaxed resize-none w-full h-full border-none outline-none rounded-md",
          placeholder: "Enter your code here...",
          spellcheck: false,
          style: "font-family: 'SF Mono', Monaco, 'Cascadia Code', 'Roboto Mono', Consolas, 'Courier New', monospace; min-height: 300px;"
        }}
      />
    {:else}
      <UnstyledButton
        type="button"
        class="block h-full w-full cursor-text border-none bg-transparent p-0 text-left"
        onclick={async () => {
          isEditing = true;
          await tick();
          textareaElement?.focus();
          autoResize();
        }}
      >
        <pre
          class="hljs m-0 p-4 text-sm font-mono leading-relaxed overflow-x-auto h-full"
          style="min-height: 300px;"
        ><code
            class="language-{language || 'plaintext'}"
          >{@render codeText()}</code></pre>
      </UnstyledButton>
    {/if}
  </div>
</div>

<style>
  .code-container {
    transition: height 0.1s ease-out;
    box-sizing: border-box;
  }
  
  .code-container pre,
  .code-container :global(textarea) {
    box-sizing: border-box;
    margin: 0;
    padding: 16px;
    font-size: 14px;
    line-height: 1.5;
    font-family: 'SF Mono', Monaco, 'Cascadia Code', 'Roboto Mono', Consolas, 'Courier New', monospace;
  }
  
  .code-container pre {
    white-space: pre-wrap;
    word-wrap: break-word;
  }
  
  .code-container :global(textarea) {
    resize: none;
    outline: none;
    border: none;
    background: #1e1e1e;
    color: #d4d4d4;
  }
  
  .code-container :global(textarea)::placeholder {
    color: #6a6a6a;
  }

  :global(.hljs) {
    background: #1e1e1e !important;
    color: #d4d4d4;
  }
  
  :global(.hljs-keyword) {
    color: #569cd6;
  }
  
  :global(.hljs-string) {
    color: #ce9178;
  }
  
  :global(.hljs-number) {
    color: #b5cea8;
  }
  
  :global(.hljs-comment) {
    color: #6a9955;
    font-style: italic;
  }
  
  :global(.hljs-function) {
    color: #dcdcaa;
  }
  
  :global(.hljs-variable) {
    color: #9cdcfe;
  }
  
  :global(.hljs-type) {
    color: #4ec9b0;
  }
  
  :global(.hljs-class) {
    color: #4ec9b0;
  }
  
  :global(.hljs-tag) {
    color: #569cd6;
  }
  
  :global(.hljs-attr) {
    color: #92c5f8;
  }
  
  :global(.hljs-value) {
    color: #ce9178;
  }

  :global(.hljs-built_in) {
    color: #4ec9b0;
  }

  :global(.hljs-literal) {
    color: #569cd6;
  }

  :global(.hljs-title) {
    color: #dcdcaa;
  }

  :global(.hljs-params) {
    color: #d4d4d4;
  }
</style>
