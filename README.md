# QuickTrickle

**QuickTrickle** is a Chrome extension that automatically detects blocked domains and seamlessly adds them to your Keenetic router's MyTrickle (MT) service. Say goodbye to manual domain management and hello to uninterrupted browsing!

![Version](https://img.shields.io/badge/version-1.0.0-blue)
![Manifest](https://img.shields.io/badge/manifest-v3-orange)

## 📸 Screenshots

<div align="center">
  <img src="screenshots/popout.png" alt="QuickTrickle Popup" width="400"/>
  <p><em>Popup interface - View and manage blocked domains</em></p>
  
  <img src="screenshots/settings.png" alt="QuickTrickle Settings" width="600"/>
  <p><em>Settings page - Configure API, groups, and behavior</em></p>
</div>

## ✨ Features

### 🎯 Core Functionality
- **Automatic Domain Detection**: Monitors network requests and detects blocked domains in real-time
- **Smart Domain Filtering**: PSL-aware domain parsing for more accurate base domain detection
- **Manual & Auto Mode**: Choose between manual approval or fully automatic domain addition

### 🚀 Auto-Add Mode
- **Set It and Forget It**: Automatically adds blocked domains to your selected MT group
- **Debounced Reload**: Intelligently waits 1 second after multiple auto-adds before reloading
- **Smart URL Recovery**: Automatically navigates to the intended URL even when the page fails to load

### 🎨 User Interface
- **Dual Tabs in Popup**: Separate **Blocked** and **Loaded** domain views
- **Group Selection**: Choose different MT groups for different domains
- **Add All Feature**: Bulk add domains in both tabs
- **Domain Metrics**: Per-domain hit counters + total hits per tab
- **Expandable URL Details**: Expand each domain to inspect URLs (failed/loaded)
- **Long URL UX**: Truncated display with one-click copy for full URL
- **Visual Feedback**: Real-time status updates with badges and notifications

### ⚙️ Customization
- **Configurable Reload Behavior**: Separate toggles for manual and auto-reload
- **Default Group Selection**: Set your preferred MT group for quick access
- **Debug Mode**: Enable detailed logging for troubleshooting
- **API Configuration**: Connect to your Keenetic router's API
- **Resilient Settings Access**: Popup Settings button has fallback open mode

## 📋 Requirements

- **Browser**: Google Chrome or Microsoft Edge (Chromium-based)
- **Router**: Keenetic router with MyTrickle service enabled
- **API Access**: MT API endpoint accessible from your network

## 🔧 Installation

### From Source

1. **Clone the repository**:
   ```bash
   git clone https://github.com/yourusername/QuickTrickle.git
   cd QuickTrickle
   ```

2. **Load in Chrome**:
   - Open Chrome and navigate to `chrome://extensions/`
   - Enable **Developer mode** (toggle in top-right)
   - Click **Load unpacked**
   - Select the `QuickTrickle` folder

3. **Configure the extension**:
   - Click the extension icon in your toolbar
   - Settings page will open automatically on first install
   - Enter your MT API URL (e.g., `http://my.keenetic.net:8080/api/v1`)
   - Select your default MT group
   - Save settings

## 🎮 Usage

### Initial Setup

1. **Open Settings** (click extension icon, then settings)
2. **Configure API Connection**:
   - Enter your Keenetic router's API base URL
   - Default: `http://my.keenetic.net:8080/api/v1`

3. **Select Groups**:
   - **Default Group**: Used for manual additions
   - **Auto-add Group**: Used when auto-add mode is enabled

4. **Configure Behavior** (optional):
   - Toggle auto-add mode on/off
   - Enable/disable page reload after adding domains
   - Enable debug logging if needed

### Manual Mode

1. Visit a website with blocked domains
2. Extension badge shows the number of blocked domains
3. Click the extension icon to open popup
4. Review domains in **Blocked** and **Loaded** tabs
5. Select MT group for each domain (or use default)
6. Click **➕ Add** to add individual domains
7. Or click **➕ Add all** to add all domains at once
8. Page reloads automatically (if enabled)

### Auto Mode

1. Enable **Auto-add** in settings
2. Select **Auto-add Group**
3. Save settings
4. Browse normally - blocked domains are added automatically!
5. Extension shows ✓ badge when domains are added
6. Page reloads automatically after 1 second

## 🏗️ Architecture

```
QuickTrickle/
├── manifest.json                 # Extension manifest (Manifest V3)
├── icons/
│   └── icon.svg                 # Extension icon (animated)
├── src/
│   ├── background/
│   │   ├── background.js        # Service worker (main coordinator)
│   │   └── webRequestMonitor.js # Network request monitoring
│   ├── popup/
│   │   ├── popup.html          # Popup UI
│   │   ├── popup.js            # Popup logic
│   │   └── popup.css           # Popup styles
│   ├── settings/
│   │   ├── settings.html       # Settings page UI
│   │   ├── settings.js         # Settings logic
│   │   └── settings.css        # Settings styles
│   └── utils/
│       ├── apiClient.js        # MT API communication
│       └── helpers.js          # Utility functions
│   └── vendor/
│       └── tldts.esm.min.js    # Vendored PSL parser for domain extraction
├── package.json
├── package-lock.json
└── README.md
```

### Key Components

#### 📡 Background Service Worker
- **background.js**: Coordinates between webRequest monitor and UI
- **webRequestMonitor.js**: Tracks both failed and loaded domains, with improved error precision
- Implements debounced reload logic
- Manages badge updates and notifications

#### 🎨 User Interface
- **popup.js**: Displays blocked domains and handles manual additions
- **settings.js**: Manages extension configuration
- Both use modular ES6 imports

#### 🔌 API Client
- **apiClient.js**: Handles all communication with MT API
- Fetches groups and rules
- Adds domains to MT groups
- Error handling, validation, and request timeouts

#### 🛠️ Utilities
- **helpers.js**: Domain filtering, logging, error detection
- Smart subdomain filtering
- IP address detection and filtering
- Local network filtering

## 🎨 Features in Detail

### Smart Domain Detection

QuickTrickle intelligently filters domains:

- ✅ **Keeps**: `example.com`, `google.com`, `youtube.com`
- ❌ **Filters out**: 
  - Subdomains: `www.example.com` → `example.com`
  - IP addresses: `192.168.1.1`, `8.8.8.8`
  - Local networks: `localhost`, `10.x.x.x`, `192.168.x.x`
  - Partial IPs: `0.1`, `1.2`
  - Chrome internal: `chrome://`, `chrome-extension://`

### Blocked vs Loaded Tabs

- **Blocked tab**: domains with failed requests (good for obvious blocking cases)
- **Loaded tab**: domains that load but may still require MT routing (geo/quality cases)
- Both tabs support per-domain add and **Add all**
- Sorting is by hit count (descending) to prioritize impact

### Request Precision Improvements

- Handles redirects (`data:`/`about:`) more accurately
- Reduces noisy `ERR_ABORTED` false positives
- Tracks loaded domains for manual routing decisions
- Prevents duplicate webRequest monitor initialization

### URL Inspection

- Expand each domain to inspect related URLs
- Blocked tab shows failed URLs
- Loaded tab shows loaded URLs
- Long URLs are truncated for readability and can be copied with one click

### Debounced Reload System

When multiple domains are added in quick succession:
1. Each addition cancels previous reload timer
2. Starts new 1-second countdown
3. Only one page reload occurs after the last domain
4. Prevents annoying multiple reloads

### URL Recovery

If a page fails to load completely:
1. Extension captures the original URL from network request
2. After adding domain to MT, navigates to saved URL
3. Prevents blank address bar issue
4. Seamless user experience

## ⚙️ Configuration Options

### Storage

All settings are stored locally using `chrome.storage.local`:

```javascript
{
  apiBase: 'http://my.keenetic.net:8080/api/v1',
  defaultGroup: 'group-id',
  autoAddEnabled: false,
  autoAddGroup: '',
  reloadAfterManual: true,
  reloadAfterAuto: true,
  enableLogging: false
}
```

## 🔒 Permissions

QuickTrickle requires the following permissions:

- **`webRequest`**: Monitor network requests to detect blocked domains
- **`storage`**: Save extension settings locally
- **`tabs`**: Reload tabs after adding domains
- **`<all_urls>`**: Monitor requests on all websites

## 🐛 Debugging

### Enable Debug Logging

1. Open extension settings
2. Scroll to **Debug** section
3. Enable **Enable logging** toggle
4. Save settings
5. Open browser console (F12) to view logs

### Common Issues

**Extension badge doesn't show blocked domains**
- Check if MT API is accessible
- Verify API URL in settings
- Enable debug logging to see errors

**Domains not being added**
- Ensure you've selected a valid MT group
- Check API connectivity
- Verify group has permission to add rules

**Settings button does not open from popup**
- Reload extension once in `chrome://extensions/`
- Popup now uses fallback settings opening mode if direct tab creation fails

**Page doesn't reload after adding**
- Check reload settings are enabled
- Look for errors in console (with debug enabled)

## 🛠️ Development

### Tech Stack

- **Manifest Version**: V3 (latest Chrome extension standard)
- **JavaScript**: ES6 modules
- **Storage**: chrome.storage.local API
- **Network**: chrome.webRequest API
- **Architecture**: Service Worker + Popup + Settings pages

### Code Style

- Modular ES6 imports/exports
- Async/await for asynchronous operations
- JSDoc comments for functions
- Consistent naming conventions
- Error handling throughout

### Building

No build process required! The extension runs directly from source.

Notes:
- `node_modules/` is ignored by git and not required at runtime.
- PSL domain parsing is bundled as a vendored file in `src/vendor/tldts.esm.min.js`.

For development:
1. Make changes to source files
2. Go to `chrome://extensions/`
3. Click reload icon on QuickTrickle card
4. Test changes