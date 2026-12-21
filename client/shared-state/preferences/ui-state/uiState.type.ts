export type IUIStateStore = {
  [key: string]: any;
  $local: {
    [key: string]: any;
  };
};

export enum UIState {
  isOnboardingComplete = "isOnboardingComplete",
  /**
   * Hides the left app menu (command-only mode)
   */
  isHideLeftNavBar = "isHideLeftNavBar",
  hideShortcutHints = "hideShortcutHints",
  /**
   * Whether the Q hot key switches to command-only mode (default) instead of
   * only hiding the app menu labels
   */
  completelyHideLeftNavBar = "completelyHideLeftNavBar",
  /**
   * Hides the labels in the app menu items
   */
  hideLeftNavMenuLabels = "hideLeftNavMenuLabels",
  /**
   * Per live action override of where it opens (overlay or right panel)
   */
  liveActionAccessMode = "liveActionAccessMode",
  arrangement = "arrangement",
  universalPropertyRecents = "universalPropertyRecents",

  //Nucleus
  nucleusOverviewPanel = "nucleusOverviewPanel",

  //Pointron
  quickFocusLayout = "quickFocusLayout",
  quickFocusTag = "quickFocusTag",
  focusComposeType = "focusComposeType",
  focusAdvancedComposeMode = "focusAdvancedComposeMode",
  journalYearSelection = "journalYearSelection",
  analyticsPage = "analyticsPage",
  manualLogQuickDuration = "manualLogQuickDuration",
  manualLogRecentObjectives = "manualLogRecentObjectives",
  manualLogDurationMethod = "manualLogDurationMethod",
  recentFocusItems = "recentFocusItems",
  focusItemsPickFromPanel = "focusItemsPickFromPanel",
  objectivePanelSelection = "objectivePanelSelection",
  /** Whether resource pages hide their right panel at a wide width, on this device. */
  resourceRightPanelCollapsed = "resourceRightPanelCollapsed",
  /**
   * Id of the focus session most recently closed on this device, so a reload or
   * another window does not reopen a session whose reset is still being written
   */
  closedFocusSessionId = "closedFocusSessionId",
  /** Side nav items recently opened in each space on this device, newest first, by space id. */
  spaceRecentItems = "spaceRecentItems",
  //Memotron
  /**
   * List of recently used capture shortcuts on capture page
   */
  captureShortcutRecents = "captureShortcutRecents",
  /**
   * Whether to open nodes upon save in capture
   */
  openNodesUponSave = "openNodesUponSave",
  memotronOverviewPanel = "memotronOverviewPanel",
  calendarLayout = "calendarLayout",
  classicCalendarScale = "classicCalendarScale",
  classicCalendarColumnWidth = "classicCalendarColumnWidth",
  calendarColumnPanel = "calendarColumnPanel",
  calendarHistoryTab = "calendarHistoryTab",
  calendarDayTimelineScale = "calendarDayTimelineScale",
  calendarDayTimelinePanelSelection = "calendarDayTimelinePanelSelection",
  showCompletedTasks = "showCompletedTasks",
  taskLibraryFiltersExpanded = "taskLibraryFiltersExpanded",
  taskLibrarySelectedSubType = "taskLibrarySelectedSubType",
  analyticsChartStandaloneShowOptions = "analyticsChartStandaloneShowOptions"
}

export enum UIStateScope {
  DEFAULT = "DEFAULT",
  PRODUCT = "PRODUCT",
  DEVICE = "DEVICE",
  /**
   * Unique to a given device access point. This will be useful to store state per access point enabling flows like having bigger and smaller screens within desktop device type.
   */
  DAP = "DAP"
}

export type IUIStateParams = {
  scope?: UIStateScope;
  /**
   * sub variables to further scope the state along with key and main scope.
   */
  subVariables?: string[];
  /**
   * @deprecated - use scope instead
   */
  isProductScoped?: boolean;
  /**
   * @deprecated - use scope instead
   */
  isDeviceScoped?: boolean;
};
