<!-- Example: Using static in a Svelte component -->
<script lang="ts">
  import Button from "@21n/ui/elements/button/Button.svelte";
  import { ButtonStyle } from "@21n/ui/elements/button/button.type";
  import { assets, assetPath } from "@nucleum/static";

  function playSound(soundType: keyof typeof assets.sounds) {
    const audio = new Audio(assets.sounds[soundType]);
    audio.play();
  }
</script>

<!-- Logo from shared assets -->
<img src={assets.nucleusLogo} alt="Nucleum Logo" class="logo" />

<!-- Sounds from shared assets -->
<div class="sound-controls">
  <Button
    style={ButtonStyle.PLAIN}
    label="Play Tick"
    onclick={() => playSound("tick")}
  />
  <Button
    style={ButtonStyle.PLAIN}
    label="Play Chime"
    onclick={() => playSound("upchime")}
  />
  <Button
    style={ButtonStyle.PLAIN}
    label="Play Notification"
    onclick={() => playSound("dingding")}
  />
</div>

<!-- Custom asset using the helper -->
<img src={assetPath("custom/my-image.png")} alt="Custom" />

<!-- Individual SVG icon -->
<img src={assets.icons.arrowBack} alt="Back Arrow" class="icon" />

<style>
  .logo {
    width: 200px;
    height: auto;
  }

  .sound-controls {
    display: flex;
    gap: 1rem;
    margin: 1rem 0;
  }

  .icon {
    width: 24px;
    height: 24px;
  }
</style>
