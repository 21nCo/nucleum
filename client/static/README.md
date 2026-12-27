# static

Shared static assets package for all product apps.

## Usage

### Basic Import
```javascript
import { assets, assetPath } from '@nucleum/static';

// Use predefined assets
const logoSrc = assets.nucleusLogo;
const soundFile = assets.sounds.dingding;
const iconSrc = assets.icons.arrowBack;

// Or construct paths dynamically
const customPath = assetPath('my-custom-asset.png');
```

### In Svelte Components
```svelte
<script>
  import { assets } from '@nucleum/static';
</script>

<img src={assets.nucleusLogo} alt="Nucleum Logo" />
<audio src={assets.sounds.upchime} />
<img src={assets.icons.arrowBack} alt="Back Arrow" />
```

See the [Nucleus Svelte example](../../apps/nucleus/examples/StaticAssetsExample.svelte)
for playing shared sounds with UI kit buttons.

### Available Assets

#### Images
- `assets.nucleusLogo` - Main nucleus logo
- `assets.favicon` - Favicon

#### Sounds  
- `assets.sounds.dingding` - Notification sound
- `assets.sounds.tick` - UI tick sound
- `assets.sounds.upchime` - Success sound
- `assets.sounds.ping` - Alert sound

#### Icons
- `assets.icons.solarBold` - Solar icon sprite
- `assets.icons.lucideBase` - Lucide icon sprite
- `assets.icons.arrowBack` - Back arrow icon

## Setup for Apps

### 1. Add to dependencies
```json
{
  "dependencies": {
    "@nucleum/static": "*"
  }
}
```

### 2. Configure static serving

**For SvelteKit apps:**
```javascript
// vite.config.js
import { staticPlugin } from '@nucleum/static/vite-plugin.js';

export default defineConfig({
  plugins: [
    sveltekit(),
    staticPlugin()
  ]
});
```

**Manual setup:**
Copy assets to your app's static directory during build:
```javascript
import { copyAssetsTo } from '@nucleum/static/build.js';
copyAssetsTo('./static');
```

## Adding New Assets

1. Add asset files to the appropriate subdirectory in `client/static/`
2. Update `index.js` to export the new asset paths
3. Update `index.d.ts` with TypeScript definitions
4. Run `npm run build` to update the manifest

## Benefits

- ✅ **Centralized**: All shared assets in one place
- ✅ **Type-safe**: Full TypeScript support
- ✅ **Optimized**: Only copy what you need
- ✅ **Consistent**: Same asset paths across all apps
- ✅ **Maintainable**: Update once, use everywhere
