ObjC.import("AppKit");
ObjC.import("WebKit");

const POLL_SECONDS = 10;
const TIMEOUT_SECONDS = 30;
const WIDTH = 1200;
const HEIGHT = 800;
const TITLE_BAR = 32;
const REFUSED = -1004;
const UTF8 = 4;
const IMAGE_LEFT = 2;
const ACCESSORY = 1;
const AT_DOCUMENT_START = 0;
const TITLED_AND_CLOSABLE = 3;
const BUFFERED = 2;
const MOVE_TO_ACTIVE_SPACE = 2;
const VERTICAL = 1;
const CENTER_X = 9;
const CENTERED_TEXT = 1;

const PAGE_SCRIPT = `(() => {
  let asked = 0;
  let clicked;
  let refused;
  addEventListener("click", (event) => {
    const link = event.target.closest?.("a[href]");
    clicked = link?.href;
    if (link && link.origin !== location.origin) link.target = "_blank";
  }, true);
  for (const edit of ["input", "change"]) addEventListener(edit, ({ target }) => {
    clicked = target.id + " " + target.value;
    if (clicked !== refused) asked = 0;
  }, true);
  const clean = () => dispatchEvent(new Event("beforeunload", { cancelable: true }));
  window.wardenUpgraded = () => { if (clean()) location.reload(); };
  addEventListener("keydown", (event) => {
    if (!event.metaKey || event.key !== "r") return;
    event.preventDefault();
    if (event.repeat) return;
    clicked = "reload";
    if (clean() || confirm("Reload this page? Your unsaved pack changes will be lost.")) location.reload();
  }, true);
  window.confirm = (question) => {
    if (Date.now() - asked < 8000 && clicked === refused) { asked = 0; return true; }
    asked = Date.now();
    refused = clicked;
    const notice = document.createElement("div");
    notice.setAttribute("role", "alert");
    notice.style.cssText = "position:fixed;inset:auto 12px 12px;z-index:99;padding:10px 14px;background:#1C2A3F;color:#FFF;border:1px solid #C9A04A";
    notice.textContent = question + " To continue, repeat the same action within 8 seconds.";
    document.body.append(notice);
    setTimeout(() => notice.remove(), 8000);
    return false;
  };
})();`;

function healthOf(text) {
  try {
    const health = JSON.parse(text);
    return health.status === "ok" && Number.isInteger(health.openAlerts) ? health : undefined;
  } catch {
    return undefined;
  }
}

function describe(state) {
  if (state.kind === "connecting") return { symbol: "shield", title: "", label: "Connecting to the Warden daemon" };
  if (state.kind === "stopped") return { symbol: "shield.slash", title: "", label: "The Warden daemon is not running", detail: "The dashboard opens here when the daemon starts. To start it, run this command in Terminal:" };
  if (state.kind === "silent") return { symbol: "shield.slash", title: "", label: "The Warden daemon is not answering", detail: "It may be busy. The dashboard returns here when the daemon answers. To start it again, run this command in Terminal:" };
  const { openAlerts } = state;
  return { symbol: "shield", title: openAlerts === 0 ? "" : ` ${openAlerts}`, label: openAlerts === 0 ? "Warden: no open alerts" : `Warden: ${openAlerts} open alert${openAlerts === 1 ? "" : "s"}` };
}

function url(text) {
  return $.NSURL.URLWithString(text);
}

function rect(x, y, w, h) {
  return $.NSMakeRect(x, y, w, h);
}

function openInBrowser(target) {
  $.NSWorkspace.sharedWorkspace.openURL(target);
}

function copyCommand(command) {
  const board = $.NSPasteboard.generalPasteboard;
  board.clearContents;
  board.setStringForType(command, "public.utf8-plain-text");
}

function load(app) {
  app.loaded = true;
  app.committed = false;
  app.web.loadRequest($.NSURLRequest.requestWithURL(url(app.base)));
}

function unload(app) {
  app.loaded = false;
  app.committed = false;
}

function commit(app) {
  app.committed = true;
  app.shownVersion = app.state.version;
  show(app, app.state);
}

function followUpgrade(app) {
  const { committed, shownVersion, state, web } = app;
  if (state.kind === "up" && committed && shownVersion !== state.version) web.evaluateJavaScriptCompletionHandler("window.wardenUpgraded()", () => {});
}

function show(app, next) {
  app.state = next;
  const { symbol, title, label, detail } = describe(app.state);
  const image = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(symbol, label);
  image.template = true;
  app.item.button.image = image;
  app.item.button.title = title;
  app.item.button.toolTip = label;
  app.item.button.setAccessibilityLabel(label);
  const up = app.state.kind === "up";
  const visible = up && app.committed;
  const { cover } = app;
  cover.title.stringValue = up ? "Opening the dashboard" : label;
  cover.detail.stringValue = detail ?? "";
  for (const view of [cover.detail, cover.command, cover.copy]) view.hidden = detail === undefined;
  cover.stack.hidden = visible;
  const revealed = visible && app.web.hidden;
  app.web.hidden = !visible;
  if (revealed) app.window.makeFirstResponder(app.web);
  if (up && app.window.isVisible && !app.loaded) load(app);
}

function check(app) {
  if (app.request !== undefined) return;
  app.body = $.NSMutableData.data;
  app.request = app.session.dataTaskWithURL(url(`${app.base}api/health`));
  app.request.resume;
}

function healthReplied(app, task, error) {
  app.request = undefined;
  if (!error.isNil()) {
    show(app, { kind: Number(error.code) === REFUSED ? "stopped" : "silent" });
    return;
  }
  const health = Number(task.response.statusCode) === 200 ? healthOf($.NSString.alloc.initWithDataEncoding(app.body, UTF8).js) : undefined;
  show(app, health === undefined ? { kind: "silent" } : { kind: "up", openAlerts: health.openAlerts, version: health.version });
  followUpgrade(app);
}

function registerDelegate(app) {
  ObjC.registerSubclass({
    name: "WardenMenuBar",
    protocols: ["WKNavigationDelegate", "WKUIDelegate", "NSURLSessionDataDelegate"],
    methods: {
      "URLSession:dataTask:didReceiveData:": { types: ["void", ["id", "id", "id"]], implementation: (_, __, data) => { app.body.appendData(data); } },
      "URLSession:task:didCompleteWithError:": { types: ["void", ["id", "id", "id"]], implementation: (_, task, error) => healthReplied(app, task, error) },
      "webView:didCommitNavigation:": { types: ["void", ["id", "id"]], implementation: () => commit(app) },
      "webView:didFailProvisionalNavigation:withError:": { types: ["void", ["id", "id", "id"]], implementation: () => unload(app) },
      "webView:didFailNavigation:withError:": { types: ["void", ["id", "id", "id"]], implementation: () => unload(app) },
      "webViewWebContentProcessDidTerminate:": { types: ["void", ["id"]], implementation: () => unload(app) },
      "webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:": {
        types: ["id", ["id", "id", "id", "id"]],
        implementation: (_, __, action) => {
          openInBrowser(action.request.URL);
          return $();
        },
      },
      "check:": { types: ["void", ["id"]], implementation: () => check(app) },
      "open:": {
        types: ["void", ["id"]],
        implementation: () => {
          check(app);
          if (app.state.kind === "up" && !app.loaded) load(app);
          $.NSApp.activateIgnoringOtherApps(true);
          app.window.makeKeyAndOrderFront($());
        },
      },
      "copyCommand:": { types: ["void", ["id"]], implementation: () => copyCommand(app.command) },
    },
  });
}

function makeSession(delegate) {
  const network = $.NSURLSessionConfiguration.ephemeralSessionConfiguration;
  network.timeoutIntervalForRequest = TIMEOUT_SECONDS;
  return $.NSURLSession.sessionWithConfigurationDelegateDelegateQueue(network, delegate, $.NSOperationQueue.mainQueue);
}

function installEditMenu() {
  const menu = $.NSMenu.alloc.init;
  const edit = $.NSMenu.alloc.initWithTitle("Edit");
  for (const [title, action, key] of [["Undo", "undo:", "z"], ["Redo", "redo:", "Z"], ["Cut", "cut:", "x"], ["Copy", "copy:", "c"], ["Paste", "paste:", "v"], ["Select All", "selectAll:", "a"], ["Close", "performClose:", "w"]]) {
    edit.addItemWithTitleActionKeyEquivalent(title, action, key);
  }
  const holder = $.NSMenuItem.alloc.init;
  holder.submenu = edit;
  menu.addItem(holder);
  $.NSApp.mainMenu = menu;
}

function makeRoot() {
  const screen = $.NSScreen.mainScreen;
  const space = screen.isNil() ? { width: WIDTH, height: HEIGHT + TITLE_BAR } : screen.visibleFrame.size;
  return $.NSView.alloc.initWithFrame(rect(0, 0, Math.min(WIDTH, space.width), Math.min(HEIGHT, space.height - TITLE_BAR)));
}

function makeWeb(root, delegate) {
  const settings = $.WKWebViewConfiguration.alloc.init;
  settings.websiteDataStore = $.WKWebsiteDataStore.nonPersistentDataStore;
  settings.userContentController.addUserScript($.WKUserScript.alloc.initWithSourceInjectionTimeForMainFrameOnly(PAGE_SCRIPT, AT_DOCUMENT_START, true));
  const web = $.WKWebView.alloc.initWithFrameConfiguration(root.bounds, settings);
  web.navigationDelegate = delegate;
  web.UIDelegate = delegate;
  web.hidden = true;
  root.addSubview(web);
  return web;
}

function makeCover(app) {
  const title = $.NSTextField.labelWithString("");
  title.font = $.NSFont.boldSystemFontOfSize(18);
  const detail = $.NSTextField.wrappingLabelWithString("");
  detail.alignment = CENTERED_TEXT;
  detail.preferredMaxLayoutWidth = 460;
  const command = $.NSTextField.labelWithString(app.command);
  command.font = $.NSFont.monospacedSystemFontOfSizeWeight(13, 0);
  command.selectable = true;
  const copy = $.NSButton.buttonWithTitleTargetAction("Copy command", app.delegate, "copyCommand:");
  const stack = $.NSStackView.stackViewWithViews($([title, detail, command, copy]));
  stack.orientation = VERTICAL;
  stack.alignment = CENTER_X;
  stack.spacing = 12;
  stack.translatesAutoresizingMaskIntoConstraints = false;
  app.root.addSubview(stack);
  stack.centerXAnchor.constraintEqualToAnchor(app.root.centerXAnchor).active = true;
  stack.centerYAnchor.constraintEqualToAnchor(app.root.centerYAnchor).active = true;
  return { title, detail, command, copy, stack };
}

function makeWindow(root) {
  const window = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(root.bounds, TITLED_AND_CLOSABLE, BUFFERED, false);
  window.title = "Warden";
  window.contentView = root;
  window.releasedWhenClosed = false;
  window.collectionBehavior = MOVE_TO_ACTIVE_SPACE;
  window.center;
  return window;
}

function makeItem(delegate, port) {
  const item = $.NSStatusBar.systemStatusBar.statusItemWithLength(-1);
  item.autosaveName = `warden-${port}`;
  item.button.imagePosition = IMAGE_LEFT;
  item.button.target = delegate;
  item.button.action = "open:";
  return item;
}

globalThis.run = function ([port]) {
  const app = {
    base: `http://127.0.0.1:${port}/`,
    command: port === "7419" ? "warden daemon install" : `warden daemon install --port ${port}`,
    state: { kind: "connecting" },
    loaded: false,
    committed: false,
  };
  registerDelegate(app);
  $.NSApplication.sharedApplication;
  $.NSApp.setActivationPolicy(ACCESSORY);
  app.delegate = $.WardenMenuBar.alloc.init;
  app.session = makeSession(app.delegate);
  installEditMenu();
  app.root = makeRoot();
  app.web = makeWeb(app.root, app.delegate);
  app.cover = makeCover(app);
  app.window = makeWindow(app.root);
  app.item = makeItem(app.delegate, port);
  show(app, app.state);
  check(app);
  $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(POLL_SECONDS, app.delegate, "check:", $(), true);
  $.NSApp.run;
};
