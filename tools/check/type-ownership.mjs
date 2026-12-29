import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const root = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const inventory = JSON.parse(
  fs.readFileSync(
    path.join(root, "docs/architecture/type-ownership-inventory.json"),
    "utf8"
  )
);
const baselineFile = "docs/architecture/type-ownership-baseline-enums.json";
const printer = ts.createPrinter({ removeComments: true });
const failures = [];
let enums = 0;
let retiredEnums = 0;
let changedEnums = 0;
let renamedEnums = 0;
/**
 * Runtime enums retired after the baseline, keyed by baseline path. A contract with
 * `retiredPath` retires its whole module; one without it retires only that enum from
 * a module whose other declarations are kept.
 */
const retiredEnumContracts = new Map([
  [
    "client/layout/layers/cache/cache.type.ts",
    [{ name: "CacheKey", retiredPath: "client/shell/layers/cache" }]
  ],
  [
    "client/types/gathery/gatheryEvent.enum.ts",
    [
      {
        name: "GatheryEvent",
        retiredPath: "client/features/spaces/gatheryEvent.enum.ts"
      }
    ]
  ],
  [
    "client/features/spaces/combination/combination.type.ts",
    [{ name: "CombinationType" }]
  ],
  [
    "client/types/interaction-mode.type.ts",
    [
      {
        name: "InteractionMode",
        retiredPath: "client/ui/elements/keyboard/interaction-mode.type.ts"
      }
    ]
  ]
]);

/**
 * Runtime enums renamed after the baseline, keyed by baseline path. Members stay
 * unchanged unless the baseline name is also listed in `changedEnumContracts`, which
 * then pins the renamed enum's members.
 */
const renamedEnumContracts = new Map([
  [
    "client/features/spaces/combination/combination.type.ts",
    { CombinationNavItemType: "SpaceNavItemType" }
  ]
]);

/** Runtime enums whose members were intentionally changed after the baseline, keyed by baseline path and pinned to their audited members. */
const changedEnumContracts = new Map([
  [
    "client/persistence/persistence.type.ts",
    [
      {
        name: "ClientStorageKey",
        members: {
          ENV: "env",
          PRODUCT: "product",
          IS_EXTENSION_LOGIN: "isExtensionLogin",
          EMBED_OAUTH: "embedOAuth",
          APP_DATA: "appData",
          STOKEN: "stoken",
          USER: "user",
          AUTHFN_TOKEN: "authfnToken",
          AUTHFN_WIDGET_TOKEN: "authfnWidgetToken",
          AUTHFN_SOCIAL_HANDOFF: "authfnSocialHandoff",
          REGION: "region",
          USER_REGION_MAP: "userRegionMap",
          USER_INFO: "userInfo",
          USER_PLAN: "userPlan",
          GUEST: "guest",
          SPACE_IN_CONTEXT: "spaceInContext",
          OFFLINE_SESSION_ID: "offlineSessionId",
          DAP_ID: "dapId",
          INTERCOM_ID: "intercomId",
          OFFLINE_MODE: "offlineMode",
          DATAFN_OFFLINABILITY: "datafnOfflinability",
          MARKDOWN_PARENT_REPAIR_AT: "markdownParentRepairAt",
          LEGACY_EVENT_TIME_REPAIR_AT: "legacyEventTimeRepairAt",
          DATAFN_E2EE_SETTINGS: "datafnE2eeSettings",
          DATAFN_E2EE_LOCAL_KEYS: "datafnE2eeLocalKeys",
          LEGACY_LOCAL_DATA_RECOVERY: "legacyLocalDataRecovery",
          LOW_DATA_MODE: "lowDataMode",
          GUEST_TOOLBAR_STATE: "guestToolbarState",
          FALLBACKS_RUN_STATUS: "fallbacksRunStatus",
          RECENTS: "recents",
          EXTENSION_BOOTUP: "extensionBootup",
          LAST_INDEXED_AT: "lastIndexedAt",
          TABLES: "tables"
        }
      }
    ]
  ],
  [
    "client/types/direction.enum.ts",
    [
      {
        name: "Placement",
        members: {
          Top: "top",
          Bottom: "bottom",
          Left: "left",
          Right: "right",
          RightStart: "right-start",
          BottomLeft: "bottom-left",
          BottomRight: "bottom-right",
          TopLeft: "top-left",
          TopRight: "top-right",
          BottomCenter: "bottom-center",
          TopCenter: "top-center",
          Center: "center"
        }
      }
    ]
  ],
  [
    "client/datafn/resource.type.ts",
    [
      {
        name: "AccessMode",
        members: {
          PAGE: "page",
          BESIDE_BASE: "beside",
          BESIDE_PAGE: "besidePage",
          SLIDESHOW: "slideshow",
          SHEET: "sheet",
          PANEL: "panel",
          OVERLAY: "overlay"
        }
      },
      {
        name: "ResourceAccessPoint",
        members: {
          BROWSER: "browser",
          LIBRARY: "library",
          JOURNAL: "journal",
          TABS: "tabs",
          SELF: "self",
          OTHER: "other",
          NODE: "node",
          NODE_LINKS: "nodelinks",
          DEFAULT_RIGHT_PANE_LINKS: "defaultrightpanelinks",
          NODE_TRACES: "nodetraces",
          COLLECTION: "collection",
          SEARCH_RESULT: "searchresult",
          MARKDOWN_EMBED: "markdownembed",
          MARKDOWN_MENTION: "markdownmention",
          MARKDOWN: "markdown",
          SPACE: "space",
          CAPTURE: "capture",
          CLIPPER: "clipper",
          PICKER: "picker",
          FORM: "form",
          OBJECTIVE: "objective",
          FOCUS: "focus",
          CALENDAR: "calendar",
          ANALYTICS: "analytics",
          MAP: "map"
        }
      }
    ]
  ],
  [
    "client/types/appStore.type.ts",
    [
      {
        name: "AppSearchParam",
        members: {
          RETURN_TO: "returnTo",
          BACK: "back",
          EDIT: "edit",
          TYPE: "type",
          PANEL: "panel",
          VIEW: "view",
          LINK: "link",
          BULK: "bulk",
          MODE: "mode",
          CLIPBOARD: "clipboard",
          STARRED: "starred",
          ARCHIVED: "archived",
          DATE: "date",
          SETTING: "setting",
          CODE: "code",
          TOKEN: "token",
          MSG: "msg",
          EXT: "ext",
          PROVIDER: "provider",
          GUEST: "guest",
          PAGE_AT: "pageAt",
          BESIDE_PAGE_AT: "besidePageAt",
          BESIDE_AT: "besideAt",
          SELECTED: "selected",
          DEPTH: "depth",
          TRAVERSE: "traverse",
          NODE_VIEW: "nodeView",
          SEARCH: "search",
          RIGHT: "right",
          MAX: "max",
          MAX_OPENED: "maxOpened"
        }
      }
    ]
  ],
  [
    "client/types/action.enum.ts",
    [
      {
        name: "Action",
        members: {
          CMD: "CMD",
          CLOSE: "CLOSE",
          CREATE: "create",
          EDIT_MODE: "EDIT_MODE",
          USER_LOGIN: "USER_LOGIN",
          USER_SIGNUP: "USER_SIGNUP",
          HELP: "help",
          SETTINGS: "cp",
          ACCOUNT: "account",
          PYOD: "mod",
          DEVELOPER: "developer",
          USER_PLAN: "USER_PLAN",
          USER_BILLING: "USER_BILLING",
          USER_PLAN_CANCELATION: "USER_PLAN_CANCELATION",
          PLAN_ONBOARDING: "plan_onboarding",
          INACTIVE_PLAN: "INACTIVE_PLAN",
          EXPIRED_PLAN: "EXPIRED_PLAN",
          TOGGLE_SIDEBAR: "TOGGLE_SIDEBAR",
          MOBILE_TOAST: "MOBILE_TOAST",
          CONFIRMATION: "CONFIRMATION",
          ROADMAP: "roadmap",
          CHANGELOG: "changelog",
          PRIVACY_POLICY: "privacy",
          TERMS_OF_SERVICE: "tos",
          TERMS_OF_SERVICE_APPLE: "tosapple",
          SEARCH: "search",
          EXTENSTION_LOGIN: "ext_login",
          EXTENSTION_UNINSTALL: "EXTENSTION_UNINSTALL",
          MARKDOWN_SHORTCUTS: "MARKDOWN_SHORTCUTS",
          HOT_KEYS: "HOT_KEYS",
          COVER_PICKER: "COVER_PICKER",
          SYNC_SETTINGS: "sync",
          ARTIFICIAL_INTELLIGENCE: "ai",
          DOCS: "docs",
          GUIDES: "guides",
          GO_BACK: "GO_BACK",
          GO_FORWARD: "GO_FORWARD",
          ADD_ITEM_TO_COLLECTION: "add-item-to-collection",
          LIBRARY: "library",
          LIBRARY_PORTRAIT: "librarypt",
          OVERVIEW: "overview",
          HOME: "home",
          MOBILEHOME: "mobilehome",
          CALENDAR: "calendar",
          BULK_LINK: "bulk-link",
          MOVE_ITEM: "move-item",
          EDIT_TASK_OBJECTIVE: "edit-task-objective",
          CALENDAR_DAY: "calendar-day",
          HISTORY: "history",
          CREDITS: "credits",
          DATA_SETTINGS: "data-settings",
          CALENDAR_SETTINGS: "calendar-settings",
          APPEARANCE_SETTINGS: "appearance-settings",
          SWITCH_APPEARANCE_PROFILE: "switch-appearance-profile",
          DATETIME_SETTINGS: "datetime-settings",
          SHORTCUTS: "shortcuts",
          ACCESSIBILITY: "accessibility",
          IMPORT_FROM_OTHER_APPS: "import-from-other-apps",
          OFFLINE_STATUS: "offline-status",
          NAVIGATOR: "navigator",
          OPEN_NAVIGATOR: "open-navigator",
          CYCLE_CONTEXT_VIEW: "cycle-context-view",
          PREVIOUS_CONTEXT_VIEW: "previous-context-view",
          NEXT_CONTEXT_VIEW: "next-context-view",
          PREVIOUS_SUB_VIEW: "previous-sub-view",
          NEXT_SUB_VIEW: "next-sub-view",
          PREVIOUS_LIST_ITEM: "previous-list-item",
          NEXT_LIST_ITEM: "next-list-item",
          RHOMBUS: "rhombus",
          TODAY: "today",
          FEED: "feed",
          NEW_COMMANDS: "new-commands"
        }
      }
    ]
  ],
  [
    "client/stores/uiState/uiState.type.ts",
    [
      {
        name: "UIState",
        members: {
          isOnboardingComplete: "isOnboardingComplete",
          isHideLeftNavBar: "isHideLeftNavBar",
          hideShortcutHints: "hideShortcutHints",
          completelyHideLeftNavBar: "completelyHideLeftNavBar",
          hideLeftNavMenuLabels: "hideLeftNavMenuLabels",
          liveActionAccessMode: "liveActionAccessMode",
          arrangement: "arrangement",
          universalPropertyRecents: "universalPropertyRecents",
          nucleusOverviewPanel: "nucleusOverviewPanel",
          quickFocusLayout: "quickFocusLayout",
          quickFocusTag: "quickFocusTag",
          focusComposeType: "focusComposeType",
          focusAdvancedComposeMode: "focusAdvancedComposeMode",
          journalYearSelection: "journalYearSelection",
          analyticsPage: "analyticsPage",
          manualLogQuickDuration: "manualLogQuickDuration",
          manualLogRecentObjectives: "manualLogRecentObjectives",
          manualLogDurationMethod: "manualLogDurationMethod",
          recentFocusItems: "recentFocusItems",
          focusItemsPickFromPanel: "focusItemsPickFromPanel",
          objectivePanelSelection: "objectivePanelSelection",
          resourceRightPanelCollapsed: "resourceRightPanelCollapsed",
          closedFocusSessionId: "closedFocusSessionId",
          spaceRecentItems: "spaceRecentItems",
          captureShortcutRecents: "captureShortcutRecents",
          openNodesUponSave: "openNodesUponSave",
          memotronOverviewPanel: "memotronOverviewPanel",
          calendarLayout: "calendarLayout",
          classicCalendarScale: "classicCalendarScale",
          classicCalendarColumnWidth: "classicCalendarColumnWidth",
          calendarColumnPanel: "calendarColumnPanel",
          calendarHistoryTab: "calendarHistoryTab",
          calendarDayTimelineScale: "calendarDayTimelineScale",
          calendarDayTimelinePanelSelection:
            "calendarDayTimelinePanelSelection",
          showCompletedTasks: "showCompletedTasks",
          taskLibraryFiltersExpanded: "taskLibraryFiltersExpanded",
          taskLibrarySelectedSubType: "taskLibrarySelectedSubType",
          analyticsChartStandaloneShowOptions: "analyticsChartStandaloneShowOptions"
        }
      }
    ]
  ],
  [
    "client/stores/preferences/preferences.type.ts",
    [
      {
        name: "Preference",
        members: {
          TRANSCRIPTION_METHOD: "transcriptionMethod",
          TRANSCRIPTION_MODEL: "transcriptionModel",
          AUTO_TRANSCRIBE: "autoTranscribe",
          TRANSCRIPTION_LANGUAGE: "transcriptionLanguage",
          NOTES_TEMPLATE: "notesTemplate",
          IMPORT_HISTORY: "importHistory",
          CALENDAR_TILE_INDICATORS_MONTH: "calendarTileIndicatorsMonth",
          CALENDAR_TILE_INDICATORS_YEAR: "calendarTileIndicatorsYear",
          HIDE_HIGHLIGHT_COLORS: "hideHighlightColors",
          CLOSE_NAVIGATOR_AFTER_OPEN: "closeNavigatorAfterOpen"
        }
      }
    ]
  ],
  [
    "client/types/layout.type.ts",
    [
      {
        name: "LayoutContext",
        members: {
          DEFAULT: null,
          MINIMIZED: null,
          THIN: null,
          THIN_WITH_LABEL: null
        }
      }
    ]
  ],
  [
    "schema/resource.enum.ts",
    [
      {
        name: "ResourceBase",
        members: {
          ALL: "ALL",
          unknown: "unknown",
          everything: "everything",
          globalPreferences: "globalPreferences",
          preferences: "preferences",
          TailwindTheme: "TailwindTheme",
          appData: "appData",
          space: "space",
          spaceInContext: "spaceInContext",
          appearance: "appearance",
          kv: "kv",
          appMenu: "appMenu",
          accessLog: "accessLog",
          uiState: "uiState",
          navigatorHistory: "navigatorHistory",
          accessTrails: "accessTrails",
          keyboardShortcuts: "keyboardShortcuts",
          mutation: "mutation",
          event: "event",
          tag: "tag",
          import: "import",
          todo: "todo",
          pointronPreferences: "pointronPreferences",
          SessionStore: "SessionStore",
          SessionStoreV2: "SessionStoreV2",
          pointSessionSnapshot: "pointSessionSnapshot",
          pointSessionFocusItems: "pointSessionFocusItems",
          pointSessionSnapshotv2: "pointSessionSnapshotv2",
          pointSessionFocusItemsv2: "pointSessionFocusItemsv2",
          PointSession: "PointSession",
          PointTask: "PointTask",
          PointTag: "PointTag",
          PointLog: "PointLog",
          PointTimer: "PointTimer",
          PointGoal: "PointGoal",
          objective: "objective",
          logsPane: "logsPane",
          targetsPane: "targetsPane",
          focusHeatmap: "focusHeatmap",
          pointAnalyticsConfig: "pointAnalyticsConfig",
          quickFocusItems: "quickFocusItems",
          task: "task",
          session: "session",
          sessionLog: "sessionLog",
          sessionFocusItems: "sessionFocusItems",
          collection: "collection",
          property: "property",
          view: "view",
          file: "file",
          place: "place",
          input: "input",
          curation: "curation",
          nodelinks: "nodelinks",
          capture: "capture",
          type: "type",
          vector: "vector",
          node: "node",
          relation: "relation",
          link: "link",
          linkTag: "linkTag",
          markdownSettings: "markdownSettings",
          highlight: "highlight",
          clipperToolbarState: "clipperToolbarState",
          clipperSync: "clipperSync"
        }
      }
    ]
  ],
  [
    "client/features/memory/markdown/md.type.ts",
    [
      {
        name: "BlockAction",
        members: {
          CONVERT: "convert",
          INSERT: "insert",
          INSERT_MANY: "insert_many",
          MENTION: "mention",
          DELETE: "delete",
          DELETE_MANY: "delete_many",
          MOVEUP: "moveup",
          MOVEDOWN: "movedown",
          LINK: "link",
          DUPLICATE: "duplicate",
          COPY_LINK: "COPY_LINK",
          INSERT_ABOVE: "INSERT_ABOVE",
          INSERT_BELOW: "INSERT_BELOW",
          COPY_BLOCK_TEXT: "COPY_BLOCK_TEXT",
          GO_TO_EXTERNAL_LINK: "GO_TO_EXTERNAL_LINK",
          FOCUS: "FOCUS",
          OPEN_AS_SPLIT: "OPEN_AS_SPLIT",
          OPEN_IN_FULL_SCREEN: "OPEN_IN_FULL_SCREEN",
          COLOR: "COLOR",
          CALLOUT_SETTINGS: "CALLOUT_SETTINGS",
          SHORTCUTS: "SHORTCUTS",
          DOWNLOAD: "DOWNLOAD",
          EMBED_PREVIEW_TOGGLE: "EMBED_PREVIEW_TOGGLE",
          CHANGE: "change",
          TAB: "tab",
          SHIFT_TAB: "shifttab",
          BACKSPACE_WITH_CONTENT: "BACKSPACE_WITH_CONTENT",
          PASTE: "paste"
        }
      }
    ]
  ],
  [
    "client/types/button.type.ts",
    [
      {
        name: "ButtonStyle",
        members: {
          DEFAULT: "default",
          PLAIN: "plain",
          OUTLINED: "outlined",
          GHOST: "ghost"
        }
      }
    ]
  ],
  [
    "client/features/spaces/combination/combination.type.ts",
    [
      {
        name: "CombinationNavItemType",
        members: {
          SECTION: "section",
          RESOURCE: "resource",
          PAGE: "page",
          DIVIDER: "divider"
        }
      }
    ]
  ],
  [
    "client/features/memory/memory-action.enum.ts",
    [
      {
        name: "MemotronAction",
        members: {
          PREVIEW_IMAGE_UPLOADER: "preview-image-uploader",
          CAPTURE: "capture",
          CAPTURE_DND: "capture-dnd",
          CAPTURE_SECONDARY: "capture2",
          JOURNAL_MODAL_VIEWER: "journal-modal-viewer",
          SERENDIPITY: "serendipity",
          PUBLISH: "publish",
          HISTORY: "history",
          EDIT_COLLECTION_PROPERTIES: "edit-collection-properties",
          CREATE_TYPE: "create-type",
          LIBRARY: "library",
          SEARCH: "search",
          PASTE_CONFIRMATION: "paste-confirmation",
          MEDIA_VIEWER: "media-viewer",
          ADD_NODE_TO_COLLECTION: "add-node-to-collection",
          BULK_LINK: "bulk-link",
          OPEN_CHAT: "open-chat",
          CALLOUT_SETTINGS: "edit-callout-settings",
          IMPORT_APP_DATA: "import-app-data",
          EDIT_CAPTURE_SHORTCUTS: "edit-capture-shortcuts",
          CAPTURE_SETTINGS: "capture-settings",
          RELATIONS_AS_SETTINGS: "relations-as-settings",
          ACTIVATE_LINK_BOX: "ACTIVATE_LINK_BOX",
          NODE_SETTINGS: "node-settings"
        }
      }
    ]
  ]
]);

/** Serializes an audited enum member contract for comparison with a declaration. */
function memberSignature(members) {
  return JSON.stringify(Object.entries(members));
}

/** Collects runtime enum members as name and initializer pairs. */
function enumMembers(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const result = new Map();
  const visit = (node) => {
    if (ts.isEnumDeclaration(node))
      result.set(
        node.name.text,
        memberSignature(
          Object.fromEntries(
            node.members.map((member) => [
              member.name.getText(source),
              member.initializer && ts.isStringLiteral(member.initializer)
                ? member.initializer.text
                : (member.initializer?.getText(source) ?? null)
            ])
          )
        )
      );
    ts.forEachChild(node, visit);
  };
  visit(source);
  return result;
}

/** Collects runtime enums without comments or formatting differences. */
function declarations(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const result = new Map();
  const visit = (node) => {
    if (ts.isEnumDeclaration(node))
      result.set(
        node.name.text,
        printer.printNode(ts.EmitHint.Unspecified, node, source)
      );
    ts.forEachChild(node, visit);
  };
  visit(source);
  return result;
}

/** Returns the text of the baseline file, made from the baseline commit in Git. */
function baselineEnums() {
  const result = {};
  for (const module of inventory.modules) {
    if (module.path.endsWith(".svelte")) continue;
    const original = execFileSync(
      "git",
      ["show", `${inventory.baseline}:${module.path}`],
      { cwd: root, encoding: "utf8" }
    );
    const found = declarations(module.path, original);
    if (found.size) result[module.path] = Object.fromEntries(found);
  }
  const content = { baseline: inventory.baseline, enums: result };
  return `${JSON.stringify(content, null, 2)}\n`;
}

/** Whether this checkout holds the baseline commit; a copy without the history does not. */
function hasBaselineCommit() {
  return (
    spawnSync("git", ["cat-file", "-e", `${inventory.baseline}^{commit}`], {
      cwd: root,
      stdio: "ignore"
    }).status === 0
  );
}

/**
 * Returns the committed baseline enums, so that the check also runs without the
 * Git history. Where the baseline commit is there, the file must equal it.
 */
function committedBaseline() {
  const file = path.join(root, baselineFile);
  if (process.argv.includes("--write-baseline"))
    fs.writeFileSync(file, baselineEnums());
  const text = fs.readFileSync(file, "utf8");
  const committed = JSON.parse(text);
  const isStale = hasBaselineCommit()
    ? text !== baselineEnums()
    : committed.baseline !== inventory.baseline;
  if (isStale)
    failures.push(
      `${baselineFile} does not match commit ${inventory.baseline}: run node tools/check/type-ownership.mjs --write-baseline`
    );
  return committed.enums;
}

const originals = committedBaseline();
for (const module of inventory.modules) {
  const candidates = new Map();
  const candidateMembers = new Map();
  for (const destination of module.destinations) {
    const file = path.join(root, destination);
    if (!fs.existsSync(file)) {
      failures.push(`Missing destination: ${destination}`);
      continue;
    }
    const text = fs.readFileSync(file, "utf8");
    for (const [name, declaration] of declarations(destination, text))
      candidates.set(name, declaration);
    for (const [name, members] of enumMembers(destination, text))
      candidateMembers.set(name, members);
  }
  for (const [name, declaration] of Object.entries(
    originals[module.path] ?? {}
  )) {
    const retired = retiredEnumContracts
      .get(module.path)
      ?.find((contract) => contract.name === name);
    if (retired) {
      const isRestored = retired.retiredPath
        ? module.disposition !== "removed" ||
          module.destinations.length !== 0 ||
          fs.existsSync(path.join(root, retired.retiredPath))
        : candidates.has(name);
      if (isRestored)
        failures.push(`Retired enum ${name} must not be restored`);
      retiredEnums++;
      continue;
    }
    const renamedTo = renamedEnumContracts.get(module.path)?.[name];
    const changed = changedEnumContracts
      .get(module.path)
      ?.find((contract) => contract.name === name);
    if (renamedTo) {
      const expected = declaration.replace(
        `enum ${name} `,
        `enum ${renamedTo} `
      );
      const isMatching = changed
        ? candidateMembers.get(renamedTo) === memberSignature(changed.members)
        : candidates.get(renamedTo) === expected;
      if (candidates.has(name))
        failures.push(`Renamed enum ${name} must not be restored`);
      else if (!isMatching)
        failures.push(`Renamed enum ${name} must match ${renamedTo}`);
      renamedEnums++;
      if (changed) changedEnums++;
      continue;
    }
    if (changed) {
      if (!candidates.has(name))
        failures.push(`Changed enum ${name} is missing from its destination`);
      else if (candidateMembers.get(name) !== memberSignature(changed.members))
        failures.push(`Runtime enum changed: ${module.path}:${name}`);
      changedEnums++;
      continue;
    }
    enums++;
    if (candidates.get(name) !== declaration)
      failures.push(`Runtime enum changed: ${module.path}:${name}`);
  }
}

for (const file of [
  "package.json",
  "package-lock.json",
  "tools/alias-map.json"
]) {
  const text = fs.readFileSync(path.join(root, file), "utf8");
  if (/@21n\/(types|shared-types)"|"(?:client|shared)\/types"/.test(text))
    failures.push(`Retired package in ${file}`);
}
for (const failure of failures) console.error(failure);
console.log(
  `Type ownership: ${inventory.modules.length} module dispositions, ${enums} unchanged runtime enums, ${retiredEnums} audited retired enums, ${changedEnums} audited changed enums, ${renamedEnums} audited renamed enums, ${failures.length} failures.`
);
process.exitCode = failures.length ? 1 : 0;
