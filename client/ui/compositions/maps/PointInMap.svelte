<script lang="ts">
  import { onMount } from "svelte";
  import type { Map } from "maplibre-gl";
  import { loadMaplibre } from "@21n/ui/compositions/maps/maplibre";
  import { mapTileStyles } from "@21n/ui/compositions/maps/map.styles";

  let {
    location = undefined,
    resolveAddress = undefined
  }: {
    location?:
    | {
        latitude?: number | string;
        longitude?: number | string;
      }
    | undefined;
    resolveAddress?:
      | ((location: {
          latitude: number;
          longitude: number;
        }) => Promise<string | undefined>)
      | undefined;
  } = $props();
  let address = $state<string | undefined>(undefined);
  let mapContainer: HTMLDivElement;

  function parseCoordinate(value: number | string | undefined) {
    if (typeof value === "number") return value;
    return typeof value === "string" && value.trim() ? Number(value) : NaN;
  }

  onMount(() => {
    const latitude = parseCoordinate(location?.latitude);
    const longitude = parseCoordinate(location?.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;

    let mounted = true;
    let map: Map | undefined;
    void loadMaplibre()
      .then((maplibre) => {
        if (!mounted) return;
        map = new maplibre.Map({
          container: mapContainer,
          style: mapTileStyles.osm as any,
          center: [longitude, latitude],
          zoom: 5
        });
      })
      .catch((error) => {
        if (mounted) console.error("Error initializing map:", error);
      });

    void Promise.resolve()
      .then(() => resolveAddress?.({ latitude, longitude }))
      .then((result) => {
        if (mounted) address = result;
      })
      .catch((error) => {
        if (mounted) console.error("Error resolving map address:", error);
      });

    return () => {
      mounted = false;
      map?.remove();
    };
  });
</script>

<div class="flex flex-col w-full">
  <div
    bind:this={mapContainer}
    class="w-full h-40 rounded-t-md"
  ></div>
  <span class="w-full flex p-2 rounded-b-md text-b2 text-fgs2">
    {address ?? ""}
  </span>
</div>
