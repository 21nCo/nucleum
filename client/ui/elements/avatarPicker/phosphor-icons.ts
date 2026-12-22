import {
  isPhosphorName,
  phosphorChunkKey,
  type PhosphorPickerWeight
} from "@21n/ui/elements/avatarPicker/phosphor-data";

type IconBodies = Record<string, string>;
type ChunkLoader = () => Promise<IconBodies>;

/** Icon bodies per weight, split by first letter so each loads on demand. */
const chunkLoaders: Record<PhosphorPickerWeight, Record<string, ChunkLoader>> = {
  regular: import.meta.glob<IconBodies>("./phosphor/regular/*.json", {
    import: "default"
  }),
  fill: import.meta.glob<IconBodies>("./phosphor/fill/*.json", {
    import: "default"
  })
};

const loadedChunks = new Map<string, IconBodies>();
const pendingChunks = new Map<string, Promise<IconBodies>>();

function chunkId(weight: PhosphorPickerWeight, key: string) {
  return `${weight}/${key}`;
}

function loadChunk(weight: PhosphorPickerWeight, key: string) {
  const id = chunkId(weight, key);
  const pending = pendingChunks.get(id);
  if (pending) return pending;
  const loader = chunkLoaders[weight][`./phosphor/${weight}/${key}.json`];
  const request = (loader ? loader() : Promise.resolve({}))
    .then((bodies) => {
      loadedChunks.set(id, bodies);
      return bodies;
    })
    .catch((error) => {
      pendingChunks.delete(id);
      throw error;
    });
  pendingChunks.set(id, request);
  return request;
}

function bodyFrom(bodies: IconBodies | undefined, name: string) {
  return bodies && Object.hasOwn(bodies, name) ? bodies[name] : undefined;
}

/** The icon's SVG body when its chunk has already loaded, else undefined. */
export function loadedPhosphorBody(
  name: unknown,
  weight: PhosphorPickerWeight
): string | undefined {
  if (!isPhosphorName(name)) return undefined;
  return bodyFrom(
    loadedChunks.get(chunkId(weight, phosphorChunkKey(name))),
    name
  );
}

/** Loads the icon's SVG body; resolves undefined for an unknown name. */
export async function loadPhosphorBody(
  name: unknown,
  weight: PhosphorPickerWeight
): Promise<string | undefined> {
  if (!isPhosphorName(name)) return undefined;
  return bodyFrom(await loadChunk(weight, phosphorChunkKey(name)), name);
}

export type PhosphorCatalogIcon = {
  name: string;
  categories: string[];
  /** Name words and tags, lowercase, for search. */
  keywords: string;
};

export type PhosphorCatalog = {
  categories: string[];
  icons: PhosphorCatalogIcon[];
};

let catalogRequest: Promise<PhosphorCatalog> | undefined;

/** Loads the picker catalog: every icon's name, categories and tags. */
export function loadPhosphorCatalog(): Promise<PhosphorCatalog> {
  catalogRequest ??= import("./phosphor/catalog.json")
    .then((module) => {
      const data = module.default as unknown as {
        categories: string[];
        icons: [string, number[], string][];
      };
      return {
        categories: data.categories,
        icons: data.icons.map(([name, categoryIndexes, tags]) => ({
          name,
          categories: categoryIndexes.map((index) => data.categories[index]),
          keywords: `${name.replace(/-/g, " ")} ${tags}`.toLowerCase()
        }))
      };
    })
    .catch((error) => {
      catalogRequest = undefined;
      throw error;
    });
  return catalogRequest;
}
