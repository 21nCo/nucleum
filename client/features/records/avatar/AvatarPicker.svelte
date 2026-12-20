<script lang="ts">
  import { fileUpload } from "@nucleum/shared-state/files/file-upload";

  import PanelSwitcher from "@21n/ui/elements/switcher/PanelSwitcher.svelte";
  import { ColorStrength } from "@21n/theme/appearance.type";
  import { deepCopy } from "@21n/shared-utils/obj.utils";
  import Divider from "@21n/ui/elements/Divider.svelte";
  import Button from "@21n/ui/elements/button/Button.svelte";
  import Icon from "@21n/ui/elements/Icon.svelte";
  import { appStoreShuffleEmojis } from "@nucleum/features/records/avatar/avatar-selection.store";
  import { userPreferences } from "@nucleum/shared-state/preferences/user-preferences.store";
  import { Size } from "@21n/ui/elements/size.enum";
  import { onMount, tick, untrack } from "svelte";
  import { debouncer } from "@21n/shared-utils/debounce";
  import {
    AvatarType,
    type IAvatar,
    type CustomUploadedAvatar,
    type AvatarWithCode,
    type IconAvatar,
    type EmojiAvatar,
    type PhosphorIconAvatar,
    AvatarPickerContext
  } from "@21n/ui/elements/avatarPicker/avatar.type";
  import { PanelSwitcherStyle } from "@21n/ui/elements/switcher/switcher.enum";
  import Text from "@21n/ui/elements/text/Text.svelte";
  import { TextStyle } from "@21n/ui/elements/text/text.enum";
  import AvatarRenderer from "@21n/ui/elements/avatarPicker/AvatarRenderer.svelte";
  import { emojis } from "@21n/ui/elements/avatarPicker/avatars";
  import {
    loadPhosphorCatalog,
    type PhosphorCatalog
  } from "@21n/ui/elements/avatarPicker/phosphor-icons";
  import { legacyMaterialCode } from "@21n/ui/elements/avatarPicker/icon-avatar";
  import { PHOSPHOR_ICON_SET } from "@21n/ui/elements/avatarPicker/phosphor-data";
  import SwitchInput from "@21n/ui/elements/toggle/SwitchInput.svelte";
  import TextInput from "@21n/ui/elements/input/TextInput.svelte";
  import UnstyledButton from "@21n/ui/elements/button/UnstyledButton.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";

  import UploadButton from "@21n/ui/elements/button/UploadButton.svelte";
  import { cn } from "@21n/ui/environment/presentation";
  import view from "@21n/ui/environment/view.store";

  let {
    mode = AvatarType.ICON,
    context = AvatarPickerContext.DEFAULT,
    avatarClickCallback = () => {},
    deleteCallback = () => {},
    closeCallback = () => {}
  }: any = $props();
  const isExpanded = $derived(
    (context === AvatarPickerContext.DEFAULT ||
      context === AvatarPickerContext.CALLOUT_AVATAR) &&
      !$view.isConstrainedWidth
  );

  const isColorNotApplicable = context === AvatarPickerContext.CALLOUT_AVATAR;

  let activeCategory = $state("");
  type StoreAvatars = {
    "Frequently Used": IAvatar[][];
    Custom: IAvatar[][];
  } & {
    [category: string]: { name: string; code: string }[][];
  };

  /** Phosphor picks grouped by each icon's first category, A to Z. */
  let phosphorIconsWithCategories: StoreAvatars = {
    "Frequently Used": [],
    Custom: []
  };
  /** Search text per icon: its name words and Phosphor tags. */
  const iconKeywords = new Map<string, string>();
  let isCatalogLoaded = $state(false);

  function categoryLabel(category: string) {
    return category.charAt(0).toUpperCase() + category.slice(1);
  }

  /**
   * A catalog entry; the picker's Fill and colour apply when it is shown.
   * `code` is null when no legacy icon matches, so saving it over an older
   * avatar clears that avatar's Material code.
   */
  function phosphorPick(name: string) {
    return {
      type: AvatarType.ICON,
      set: PHOSPHOR_ICON_SET,
      name,
      code: legacyMaterialCode(name) ?? null
    } as PhosphorIconAvatar;
  }

  function buildIconCategories(catalog: PhosphorCatalog) {
    const grouped: Record<string, PhosphorIconAvatar[][]> = {};
    for (const category of catalog.categories) {
      grouped[categoryLabel(category)] = [];
    }
    for (const icon of catalog.icons) {
      iconKeywords.set(icon.name, icon.keywords);
      const primary = icon.categories[0];
      if (!primary) continue;
      grouped[categoryLabel(primary)].push([phosphorPick(icon.name)]);
    }
    phosphorIconsWithCategories = {
      "Frequently Used": phosphorIconsWithCategories["Frequently Used"],
      Custom: phosphorIconsWithCategories.Custom,
      ...grouped
    } as StoreAvatars;
  }
  let emojisWithCategories: StoreAvatars = {
    "Frequently Used": [],
    Custom: [],
    ...emojis
  };
  /**
   * A copy of the store avatars based on the mode. Whose items wont be modified except for the frequently used and custom as we add them later.
   * @summary To store the avatars based on the mode.
   */
  let storeAvatars = $state(
    mode == AvatarType.ICON
      ? phosphorIconsWithCategories
      : emojisWithCategories
  );

  let storeAvatarsKey = $state(Object.keys(storeAvatars));
  let storeAvatarsKV = $state(Object.entries(storeAvatars));

  /**
   * To add the next set of emojis based on the previously added emojis
   */
  let previousKVIndex = -1;
  let isLoadingMore = false;

  /**
   * To store the avatars based on the mode. And load the additional avatars when scrolls happens.
   */
  let lazyLoadedAvatars = $state<any>({});
  /**
   * Initially maintains the copy of lazyLoadedAvatars based on the mode. The primary utility of this variable is to diplay the avatars passed to it.
   * @summary Mutable Store Avatar for Search purpose.
   */
  let avatars = $state<any>({});
  let avatarsParentContainer = $state<HTMLDivElement>();
  $effect(() => {
    if (!mode || !avatarsParentContainer) return;
    avatarsParentContainer.scrollTo({ top: 0, left: 0, behavior: "smooth" });
  });
  const avatarKeys = $derived(Object.keys(avatars));

  /**
   * Saves one picker preference when it differs from the stored one. Runs
   * untracked: setAvatarPicker reads the preferences it writes, so a tracked
   * write re-ran its effect without end and froze the app.
   */
  function saveAvatarPickerPreference<
    K extends "filled" | "skinIndex" | "iconColor"
  >(key: K, value: (typeof $userPreferences.avatarPicker)[K]) {
    if (userPreferences.get().avatarPicker?.[key] === value) return;
    userPreferences.setAvatarPicker({ [key]: value });
  }

  let checked = $state($userPreferences.avatarPicker.filled);
  $effect(() => {
    const next = checked;
    untrack(() => saveAvatarPickerPreference("filled", next));
  });
  let skinTones = [
    "#FFCC22",
    "#FADCBC",
    "#DEBB90",
    "#BB9167",
    "#8E562E",
    "#553319"
  ];
  let skinIndex = $state($userPreferences.avatarPicker.skinIndex);
  $effect(() => {
    const next = skinIndex;
    untrack(() => saveAvatarPickerPreference("skinIndex", next));
  });
  let colorPalate = ["bw", "#FFC107", "#FF6F61", "#00B7EB", "#63c99c"];
  let iconColor = $state($userPreferences.avatarPicker.iconColor);
  $effect(() => {
    const next = iconColor;
    untrack(() => saveAvatarPickerPreference("iconColor", next));
  });
  let searchQuery = $state("");
  let hoveredName = $state<string>();
  let shuffleEmojis = $appStoreShuffleEmojis;

  function resolvePreviewAvatar(emote: IAvatar[]) {
    const activeAvatar = emote.length === 1 ? emote[0] : emote[skinIndex];
    if ("file" in activeAvatar && activeAvatar.file) {
      return activeAvatar;
    }
    return {
      ...("set" in activeAvatar ? { set: activeAvatar.set } : {}),
      ...("code" in activeAvatar && activeAvatar.code
        ? { code: activeAvatar.code }
        : {}),
      color:
        "color" in activeAvatar && typeof activeAvatar.color === "string"
          ? activeAvatar.color
          : iconColor,
      isFilled:
        "isFilled" in activeAvatar && typeof activeAvatar.isFilled === "boolean"
          ? activeAvatar.isFilled
          : checked,
      type: mode,
      name: activeAvatar.name,
      frequency:
        typeof activeAvatar.frequency === "number" ? activeAvatar.frequency : 0
    } as IAvatar;
  }

  function updateUsedAndCustomAvatars(prefs: any) {
    storeAvatars["Frequently Used"] = (
      mode == AvatarType.ICON
        ? prefs.avatarPicker.usedIcons
        : prefs.avatarPicker.usedEmojis
    )
      ?.slice(0, 50)
      .filter((emote: any) => emote[0]?.frequency > 2);
    storeAvatars["Custom"] = (
      mode == AvatarType.ICON
        ? prefs.avatarPicker.usedIcons
        : prefs.avatarPicker.usedEmojis
    )?.filter((emote: any) => "file" in emote[0] && emote[0].file);
    lazyLoadedAvatars["Frequently Used"] = storeAvatars["Frequently Used"];
    lazyLoadedAvatars["Custom"] = storeAvatars["Custom"];
    if (searchQuery.trim()) onSearchInputHandler();
    else avatars = lazyLoadedAvatars;
  }

  let catalogError = $state(false);

  async function ensureIconCatalog() {
    if (isCatalogLoaded) return true;
    catalogError = false;
    try {
      buildIconCategories(await loadPhosphorCatalog());
    } catch {
      catalogError = true;
      return false;
    }
    isCatalogLoaded = true;
    return true;
  }

  /** Points the picker at the icon categories, loaded or still empty. */
  function useIconCategories() {
    storeAvatars = phosphorIconsWithCategories;
    storeAvatarsKey = Object.keys(storeAvatars);
    updateUsedAndCustomAvatars($userPreferences);
    storeAvatarsKV = Object.entries(storeAvatars);
  }

  /**
   * Shows the Phosphor icons once the catalog has loaded. The saved
   * Frequently Used and Custom lists are filled in before the category
   * entries are copied for lazy loading, and a query typed while the
   * catalog was loading is applied to the icon set.
   */
  async function showIcons() {
    if (!(await ensureIconCatalog())) return;
    if (mode !== AvatarType.ICON) return;
    useIconCategories();
    await lazyLoadAvatars();
    if (searchQuery.trim()) onSearchInputHandler();
  }

  onMount(() => {
    if (mode == AvatarType.ICON) showIcons();
    else lazyLoadAvatars();
    let userPrefSub: any;
    if (context === AvatarPickerContext.DEFAULT) {
      userPrefSub = userPreferences.subscribe((prefs) => {
        updateUsedAndCustomAvatars(prefs);
      });
    }
    return () => {
      if (userPrefSub) userPrefSub();
    };
  });

  async function lazyLoadAvatars() {
    if (isLoadingMore) return;
    isLoadingMore = true;

    try {
      if (mode == AvatarType.ICON) {
        if (!isCatalogLoaded) return;
        if (previousKVIndex === -1) {
          for (const [category, icons] of storeAvatarsKV.slice(0, 4)) {
            lazyLoadedAvatars[category] = icons;
          }
          previousKVIndex = 3;
          const first = storeAvatarsKV.findIndex(([, list]) => list.length > 0);
          if (first !== -1) activeCategory = "AVT" + first;
        } else if (previousKVIndex + 1 < storeAvatarsKV.length) {
          previousKVIndex++;
          const [category, icons] = storeAvatarsKV[previousKVIndex];
          lazyLoadedAvatars[category] = icons;
        }
        if (!hasSearchTerms()) avatars = { ...lazyLoadedAvatars };
      } else if (mode == AvatarType.EMOJI) {
        if (previousKVIndex === -1) {
          const initialCategories = storeAvatarsKV.slice(0, 3);
          for (const [category, emojis] of initialCategories) {
            lazyLoadedAvatars[category] = emojis.slice(0, 100);
          }
          avatars = { ...lazyLoadedAvatars };
          previousKVIndex = 2;
          return;
        }
        previousKVIndex++;
        if (previousKVIndex < storeAvatarsKV.length) {
          const [category, emojis] = storeAvatarsKV[previousKVIndex];
          lazyLoadedAvatars[category] = emojis.slice(0, 100);
          avatars = { ...lazyLoadedAvatars };
        }
      }
    } finally {
      isLoadingMore = false;
    }
  }

  /**
   * Invoked when the shuffle button is clicked.Depending on the mode It picks a random emoji from $appStoreShuffleEmojis or random icon from the used list and emits the avatar clicked. Finally closes the avatar picker.
   * @summary To pick a random emoji or icon.
   */
  function ShufflePick() {
    let avatar;
    if (mode == AvatarType.ICON) {
      const icons = Object.entries(phosphorIconsWithCategories)
        .filter(([key]) => key !== "Frequently Used" && key !== "Custom")
        .flatMap(([, list]) => list as IAvatar[][]);
      if (!icons.length) return;
      avatar = icons[Math.floor(Math.random() * icons.length)][0];
    } else {
      let emojiCategories = Object.keys(emojis);
      let pickedCategory =
        emojiCategories[Math.floor(Math.random() * emojiCategories.length)];
      avatar =
        emojis[pickedCategory][
          Math.floor(Math.random() * emojis[pickedCategory].length)
        ][0];
    }
    addToUsedList(avatar);
  }

  /**
   * When scroll happens within the avatarsParentContainer this function is invoked. It checks the scroll position and highlights the corresponding panel item.
   * @summary To higlight the panel item
   * @desc avt - Avatar Category Indicators Class
   * @desc AVT - Avatar Category Containers Class
   */
  const handleScroll = debouncer(function () {
    const container = avatarsParentContainer;
    if (!container) return;
    const scrollBottom = container.scrollTop + container.clientHeight;

    if (scrollBottom + 100 >= container.scrollHeight && !isLoadingMore) {
      lazyLoadAvatars();
    }

    const scrollTop = container.scrollTop;
    const avtContainers = document.querySelectorAll(".AVT");

    requestAnimationFrame(() => {
      avtContainers.forEach((avtContainer: any) => {
        const avtContainerHeight = avtContainer.offsetHeight;
        const avtContainerTop = avtContainer.offsetTop - 10;

        if (
          scrollTop > avtContainerTop &&
          scrollTop < avtContainerTop + avtContainerHeight
        ) {
          activeCategory = avtContainer.id;
        }
      });
    });
  }, 16); // Debounce to roughly match 60fps

  /**
   * When a panel item is clicked this function is invoked. It scrolls the avatarsParentContainer to the corresponding panel item category.
   * @summary To scroll to the corresponding panel item category
   * @param event
   */
  async function scrollToCategory(categoryIndex: number) {
    if (isNaN(categoryIndex)) return;
    if (searchQuery) clearSearch();

    isLoadingMore = true;
    try {
      for (let i = 0; i <= categoryIndex; i++) {
        const [category, list] = storeAvatarsKV[i] || [];
        if (category && !lazyLoadedAvatars[category]) {
          lazyLoadedAvatars[category] =
            mode === AvatarType.EMOJI ? list.slice(0, 100) : list;
        }
      }
      if (mode === AvatarType.ICON && isCatalogLoaded) {
        previousKVIndex = Math.max(previousKVIndex, categoryIndex);
      }
      avatars = { ...lazyLoadedAvatars };
      await tick();
    } finally {
      isLoadingMore = false;
    }

    const currentElement = document.getElementById("AVT" + categoryIndex);
    if (currentElement) {
      requestAnimationFrame(() => {
        avatarsParentContainer?.scrollTo({
          top: currentElement.offsetTop,
          left: 0,
          behavior: "smooth"
        });
      });
    }
  }
  /** Words of an icon search query; separators alone make no terms. */
  function searchTerms(query: string) {
    return query.split(/[\s_-]+/).filter(Boolean);
  }

  /**
   * Whether the query filters the grid. Icon search matches word prefixes,
   * so separators alone do not filter; emoji search matches the whole
   * trimmed query as a substring of the name, as before.
   */
  function hasSearchTerms() {
    const query = searchQuery.trim().toLocaleLowerCase();
    return mode === AvatarType.ICON
      ? searchTerms(query).length > 0
      : query !== "";
  }

  /**
   * When the search input is changed this function is invoked. It filters the avatars based on the search input and displays the same.It Considers even removinng the entire string typed or resseting as trigger.
   * @summary To filter the avatars based on the search input
   */
  function onSearchInputHandler() {
    const searchValue = searchQuery.trim().toLocaleLowerCase();
    if (searchValue == "") {
      avatars = { ...lazyLoadedAvatars };
      return;
    }
    const terms = searchTerms(searchValue);
    if (mode === AvatarType.ICON && terms.length === 0) {
      avatars = { ...lazyLoadedAvatars };
      return;
    }
    const matchesTerms = (text: string) => {
      const words = text.split(/[\s_-]+/);
      return terms.every((term) => words.some((word) => word.startsWith(term)));
    };
    let tempAvatars: any = {};
    for (let key of storeAvatarsKey) {
      for (let emote of storeAvatars[key as keyof typeof storeAvatars] ?? []) {
        let searchIndex = emote.length == 1 ? 0 : skinIndex;
        const candidate = emote[searchIndex];
        const emoteName = candidate?.name?.toLowerCase() ?? "";
        const haystack =
          mode === AvatarType.ICON && candidate && "set" in candidate
            ? (iconKeywords.get(candidate.name) ?? emoteName)
            : emoteName;
        const isMatch =
          mode === AvatarType.ICON
            ? matchesTerms(haystack)
            : haystack.includes(searchValue);
        if (isMatch) {
          if (tempAvatars[key] == undefined) tempAvatars[key] = [];
          tempAvatars[key].push(emote);
        }
      }
    }
    avatars = tempAvatars;
  }
  /**
   *Debounced version of the onSearchInputHandler function to reduce the unnecessary calls when the user as not completed typing.
   */
  let debouncedSearch = debouncer(onSearchInputHandler, 200);

  function clearSearch() {
    searchQuery = "";
    avatars = { ...lazyLoadedAvatars };
  }

  /**
   * Invoked by itemClickHandler. It checks if the item is present already in the used list,if presents just increases the frequency else adds it with frequency initialised as 1. Finally sorts the used list based on the frequency and emits the avatar Clicked.
   * @summary To add the clicked emoji or icon to the used list.
   * @param emote - The clicked emoji or icon.
   */
  function addToUsedList(emote: any) {
    let tempEmote = deepCopy(emote) as IAvatar;
    if (mode == AvatarType.ICON) {
      const usedIcons = [...($userPreferences.avatarPicker?.usedIcons ?? [])];
      let index = usedIcons.findIndex((el) => {
        return (
          el[0].name == emote.name &&
          ("set" in el[0] ? el[0].set : undefined) ===
            ("set" in emote ? emote.set : undefined) &&
          (("file" in el[0] && el[0].file !== undefined) ||
            ("color" in el[0] &&
              el[0].color == iconColor &&
              "isFilled" in el[0] &&
              el[0].isFilled == checked))
        );
      });
      if (index == -1) {
        tempEmote = tempEmote as AvatarWithCode<IconAvatar>;
        tempEmote.type = AvatarType.ICON;
        tempEmote.frequency = 1;
        tempEmote.color = iconColor;
        tempEmote.isFilled = checked;
        usedIcons.push([tempEmote]);
      } else {
        const current = usedIcons[index]?.[0];
        if (current) {
          current.frequency = (current.frequency ?? 0) + 1;
          tempEmote = current;
        }
      }
      usedIcons.sort((a, b) => (b[0].frequency ?? 0) - (a[0].frequency ?? 0));
      userPreferences.setAvatarPicker({ usedIcons });
    } else {
      const usedEmojis = [...($userPreferences.avatarPicker?.usedEmojis ?? [])];
      let index = usedEmojis.findIndex((el) => {
        return (
          el[0].name == emote.name &&
          ("set" in el[0] ? el[0].set : undefined) ===
            ("set" in emote ? emote.set : undefined) &&
          (("file" in el[0] && el[0].file !== undefined) ||
            ("code" in el[0] && el[0].code == emote.code))
        );
      });
      if (index == -1) {
        tempEmote = tempEmote as AvatarWithCode<EmojiAvatar>;
        tempEmote.type = AvatarType.EMOJI;
        tempEmote.frequency = 1;
        usedEmojis.push([tempEmote]);
      } else {
        const current = usedEmojis[index]?.[0];
        if (current) {
          current.frequency = (current.frequency ?? 0) + 1;
          tempEmote = current;
        }
      }

      usedEmojis.sort((a, b) => (b[0].frequency ?? 0) - (a[0].frequency ?? 0));
      userPreferences.setAvatarPicker({ usedEmojis });
    }
    avatarClickCallback(
      "set" in tempEmote && tempEmote.set === PHOSPHOR_ICON_SET
        ? tempEmote
        : { ...tempEmote, set: null }
    );
  }
  /**
   * When an emoji or icon is clicked this function is invoked. if the avatar is an emoji, checks, it's a normal emoji or emoji with skins and invokes the addToFrequntlyUsed method with corresponding skin.If avatar is an icon,the color and fill is handled in addToUsedList method thus this function just invokes with the icon clicked.Finally Closes the avatar picker.
   * @summary To handle the click event of the emoji or icon.
   * @param emote - The clicked emoji or icon.
   * */
  function itemClickHandler(emote: any) {
    if (searchQuery) clearSearch();
    if (emote.length == 1) addToUsedList(emote[0]);
    else addToUsedList(emote[skinIndex]);
    closeCallback();
  }
  /**
   * Invoked when the custom upload button is clicked. It triggers the file input element to open the file picker.
   * @summary To programatically trigger click on the the file input element.
   */
  function triggerFileInput() {
    const inputElement = document.getElementById("myFile");
    inputElement?.click();
  }

  async function uploadedImageToEmote(input: any) {
    let imageLocalURL = new Blob([input], { type: input.type });
    let customName = input.name.split(".")[0].trim();
    let fileSaveResponse = await fileUpload.uploadFileV2(
      input.type,
      customName,
      imageLocalURL
    );
    return {
      name: customName,
      file: fileSaveResponse?.[0]?.id,
      frequency: 0,
      type: AvatarType.CUSTOM_UPLOAD
    } as CustomUploadedAvatar;
  }
  /**
   * Invoked when the click event happens on file input element. It first checks the filename already exists if not then uploads the custom avatar to the s3 and adds the avatar returned URL to the used list.
   * @summary To add custom avatar to the used list.
   */
  async function customUploadHandler(event: any) {
    let input = event.target.files[0];
    let customName = input.name.split(".")[0].trim();
    if (mode == AvatarType.ICON) {
      for (let icon of $userPreferences.avatarPicker.usedIcons ?? []) {
        if (icon[0]?.name?.toLowerCase() == customName.toLowerCase()) {
          alert("The icon name already exists. Please rename and upload");
          return;
        }
      }
      let emote = await uploadedImageToEmote(input);
      userPreferences.setAvatarPicker({
        usedIcons: [...$userPreferences.avatarPicker.usedIcons, [emote]]
      });
    } else {
      for (let emoji of $userPreferences.avatarPicker.usedEmojis ?? []) {
        if (emoji[0]?.name?.toLowerCase() == customName.toLowerCase()) {
          alert("The emoji name already exists. Please rename and upload");
          return;
        }
      }
      let emote = await uploadedImageToEmote(input);
      userPreferences.setAvatarPicker({
        usedEmojis: [...$userPreferences.avatarPicker.usedEmojis, [emote]]
      });
    }
  }

  async function handleModeSwitch(e: any) {
    mode = e.detail.toUpperCase();
    lazyLoadedAvatars = {};
    avatars = {};
    previousKVIndex = -1;
    isLoadingMore = false;
    searchQuery = "";

    if (avatarsParentContainer) {
      avatarsParentContainer.scrollTop = 0;
    }

    if (mode === AvatarType.ICON) {
      useIconCategories();
      await showIcons();
      return;
    }
    storeAvatars = emojisWithCategories;

    updateUsedAndCustomAvatars($userPreferences);
    storeAvatarsKV = Object.entries(storeAvatars);
    storeAvatarsKey = Object.keys(storeAvatars);
    await lazyLoadAvatars();
  }
</script>

{#snippet searchField()}
  <TextInput
    bind:value={searchQuery}
    placeholder={hoveredName ?? "Search"}
    ariaLabel={mode === AvatarType.ICON ? "Search icons" : "Search emoji"}
    icon="search"
    fieldSize={Size.sm}
    isShowClearControl={searchQuery !== ""}
    testId="avatar-picker-search"
    onInput={debouncedSearch}
    onClear={clearSearch}
    onCancel={clearSearch}
  />
{/snippet}

<div
  class={cn(
    "bg-bgs1 mo:h-96 h-[30.5rem] border border-brs2 rounded-md max-w-full flex flex-col",
    {
      "w-[35rem]": isExpanded,
      "cw:w-full w-[24rem]": !isExpanded
    }
  )}
  data-testid="avatar-picker"
>
  <div class="flex items-center gap-2 h-12 shrink-0 border-b border-b-brs2 p-2">
    <div
      class={cn("flex items-center h-full px-2", {
        "flex-1": !isExpanded,
        "w-3/10 shrink-0": isExpanded
      })}
    >
      {#if context === AvatarPickerContext.RATING_AVATAR}
        <Text content="Pick an icon" style={TextStyle.SECTION_HEADING_SMALL} />
      {:else}
        <PanelSwitcher
          items={["Icon", "Emoji"]}
          size={Size.sm}
          style={PanelSwitcherStyle.TRAIN}
          value={mode == AvatarType.ICON ? "Icon" : "Emoji"}
          onSwitch={handleModeSwitch}
        />
      {/if}
    </div>
    {#if isExpanded}
      <div class="flex-1 min-w-0">
        {@render searchField()}
      </div>
    {/if}
    <div class="flex items-center shrink-0">
      <Button
        icon="randomize"
        tooltip="Randomize"
        size={Size.sm}
        isDisabled={mode === AvatarType.ICON && !isCatalogLoaded}
        onclick={ShufflePick}
      />
      <Button
        icon="trash"
        tooltip="Remove"
        size={Size.sm}
        onclick={() => {
          deleteCallback();
        }}
      />
      {#if $view.isConstrainedWidth}
        <Button
          icon="cross"
          tooltip="Close"
          size={Size.sm}
          onclick={() => {
            closeCallback();
          }}
        />
      {/if}
    </div>
  </div>
  {#if !isExpanded}
    <div class="px-2 pt-2 shrink-0">
      {@render searchField()}
    </div>
  {/if}
  <div class="flex flex-1 min-h-0">
    {#if isExpanded}
      <div
        class="w-3/10 shrink-0 h-full flex flex-col gap-2 px-2 py-2 border-r border-r-brs2"
      >
        <div class="px-2 text-left">
          <Text content="Category" style={TextStyle.SECTION_HEADING_SMALL} />
        </div>
        <div class="flex flex-col gap-0.5 flex-1 min-h-0 overflow-y-auto">
          {#each storeAvatarsKey as key, index (key)}
            {#if storeAvatars[key] !== undefined && storeAvatars[key].length > 0}
              <Button
                label={key}
                size={Size.sm}
                style={ButtonStyle.GHOST}
                isExpandToFullWidth={true}
                class={cn("!justify-start shrink-0 text-b3", {
                  "!text-aps1 bg-aps3":
                    !hasSearchTerms() && activeCategory == "AVT" + index
                })}
                testId={"avatar-picker-category-" + index}
                onclick={() => scrollToCategory(index)}
              />
            {/if}
          {/each}
        </div>
        {#if mode == AvatarType.ICON}
          <Divider colorStrength={ColorStrength.Strong} thickness={2} />
          <SwitchInput label={{ label: "Fill" }} bind:checked size={Size.sm} />
        {/if}
        <UploadButton size={Size.sm} oninput={customUploadHandler} />
      </div>
    {/if}
    <div class="flex flex-col flex-1 min-w-0 h-full">
      {#if (!isColorNotApplicable && mode === AvatarType.ICON) || mode === AvatarType.EMOJI}
        <div
          class="w-full h-11 shrink-0 flex items-center gap-3 px-4 border-b border-b-brs2 bg-bgs2"
        >
          {#if mode === AvatarType.ICON}
            {#each colorPalate as color}
              <span
                class={cn(
                  "inline-flex justify-center items-center rounded-full w-7 h-7",
                  {
                    border: iconColor == color,
                    "border-fgs2": color === "bw"
                  }
                )}
                style:border-color={color !== "bw" ? color : ""}
              >
                <UnstyledButton
                  aria-label={color === "bw"
                    ? "Default icon colour"
                    : `Icon colour ${color}`}
                  aria-pressed={iconColor == color}
                  data-testid={"avatar-picker-colour-" + color}
                  onclick={() => (iconColor = color)}
                  class={cn("rounded-full w-5 h-5", {
                    "bg-fgs2": color === "bw"
                  })}
                  style={color !== "bw" ? `background-color:${color}` : ""}
                >
                  {#if color === "bw"}
                    <svg viewBox="0 0 100 100" class="w-full h-full" aria-hidden="true">
                      <circle cx="50" cy="50" r="50" class="fill-bgs1" />
                      <path d="M50 0A50 50 0 0 1 50 100V0Z" class="fill-fgs1" />
                    </svg>
                  {/if}
                </UnstyledButton>
              </span>
            {/each}
          {:else if mode === AvatarType.EMOJI}
            {#each skinTones as skin, index}
              <span
                class="inline-flex justify-center items-center rounded-full w-7 h-7"
                style:border={skinIndex == index ? `1px solid ${skin}` : ""}
              >
                <UnstyledButton
                  onclick={() => (skinIndex = index)}
                  aria-label={`Emoji skin tone ${index + 1}`}
                  aria-pressed={skinIndex == index}
                  class="rounded-full w-5 h-5"
                  style={`background-color:${skin}`}
                />
              </span>
            {/each}
          {/if}
        </div>
      {/if}
      <div
        bind:this={avatarsParentContainer}
        onscroll={handleScroll}
        class="relative w-full flex-1 min-h-0 overflow-auto pt-1"
      >
        {#if mode === AvatarType.ICON && catalogError}
          <div class="flex flex-col items-start gap-2 p-4">
            <Text
              content="Icons could not be loaded. Try again, or reload the page if it keeps failing."
              style={TextStyle.SECTION_DESCRIPTION}
            />
            <Button label="Retry" size={Size.sm} onclick={showIcons} />
          </div>
        {:else if mode === AvatarType.ICON && !isCatalogLoaded}
          <div class="p-4">
            <Text content="Loading icons..." style={TextStyle.SECTION_DESCRIPTION} />
          </div>
        {:else if searchQuery.trim() && avatarKeys.every((key) => !avatars[key]?.length)}
          <div class="p-4">
            <Text content="No matches" style={TextStyle.SECTION_DESCRIPTION} />
          </div>
        {/if}
        {#each avatarKeys as key, index}
          {#if avatars[key] !== undefined && avatars[key].length > 0}
            <div
              id={"AVT" + storeAvatarsKey.indexOf(key)}
              class="AVT flex flex-col p-2"
            >
              <p class="text-b4 text-fgs3 px-2 text-left">{key}</p>
              <div class="flex flex-wrap">
                {#each avatars[key] as emote, index (index)}
                  <UnstyledButton
                    aria-label={emote[0].name}
                    onclick={() => itemClickHandler(emote)}
                    onmouseenter={() => (hoveredName = emote[0].name)}
                    onmouseleave={() => (hoveredName = undefined)}
                    onfocus={() => (hoveredName = emote[0].name)}
                    onblur={() => (hoveredName = undefined)}
                    class="flex justify-center items-center h-8 w-8 p-1 rounded-md hover:bg-bgs2"
                  >
                    <AvatarRenderer
                      isHoverEnabled={true}
                      avatar={resolvePreviewAvatar(emote)}
                      size={Size.lg}
                    />
                  </UnstyledButton>
                {/each}
              </div>
            </div>
          {/if}
        {/each}
      </div>
    </div>
  </div>
</div>
