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
  addEventListener("keydown", (event) => {
    if (!event.metaKey || event.key !== "r") return;
    event.preventDefault();
    if (event.repeat) return;
    clicked = "reload";
    const clean = dispatchEvent(new Event("beforeunload", { cancelable: true }));
    if (clean || confirm("Reload this page? Your unsaved pack changes will be lost.")) location.reload();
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

function run([port]) {
  const base = `http://127.0.0.1:${port}/`;
  const command = port === "7419" ? "warden daemon install" : `warden daemon install --port ${port}`;
  const url = (text) => $.NSURL.URLWithString(text);
  const rect = (x, y, w, h) => $.NSMakeRect(x, y, w, h);
  let state = { kind: "connecting" };
  let request;
  let body;
  let loaded = false;
  let committed = false;

  const openInBrowser = (target) => $.NSWorkspace.sharedWorkspace.openURL(target);
  const load = () => {
    loaded = true;
    committed = false;
    web.loadRequest($.NSURLRequest.requestWithURL(url(base)));
  };
  const unload = () => {
    loaded = false;
    committed = false;
  };
  const show = (next) => {
    state = next;
    const { symbol, title, label, detail } = describe(state);
    const image = $.NSImage.imageWithSystemSymbolNameAccessibilityDescription(symbol, label);
    image.template = true;
    item.button.image = image;
    item.button.title = title;
    item.button.toolTip = label;
    item.button.setAccessibilityLabel(label);
    const up = state.kind === "up";
    const visible = up && committed;
    coverTitle.stringValue = up ? "Opening the dashboard" : label;
    coverDetail.stringValue = detail ?? "";
    for (const view of [coverDetail, coverCommand, copy]) view.hidden = detail === undefined;
    cover.hidden = visible;
    const revealed = visible && web.hidden;
    web.hidden = !visible;
    if (revealed) window.makeFirstResponder(web);
    if (up && window.isVisible && !loaded) load();
  };
  const check = () => {
    if (request !== undefined) return;
    body = $.NSMutableData.data;
    request = session.dataTaskWithURL(url(`${base}api/health`));
    request.resume;
  };

  ObjC.registerSubclass({
    name: "WardenMenuBar",
    protocols: ["WKNavigationDelegate", "WKUIDelegate", "NSURLSessionDataDelegate"],
    methods: {
      "URLSession:dataTask:didReceiveData:": { types: ["void", ["id", "id", "id"]], implementation: (_, __, data) => { body.appendData(data); } },
      "URLSession:task:didCompleteWithError:": {
        types: ["void", ["id", "id", "id"]],
        implementation: (_, task, error) => {
          request = undefined;
          if (!error.isNil()) {
            show({ kind: Number(error.code) === REFUSED ? "stopped" : "silent" });
            return;
          }
          const health = Number(task.response.statusCode) === 200 ? healthOf($.NSString.alloc.initWithDataEncoding(body, UTF8).js) : undefined;
          show(health === undefined ? { kind: "silent" } : { kind: "up", openAlerts: health.openAlerts });
        },
      },
      "webView:didCommitNavigation:": { types: ["void", ["id", "id"]], implementation: () => { committed = true; show(state); } },
      "webView:didFailProvisionalNavigation:withError:": { types: ["void", ["id", "id", "id"]], implementation: unload },
      "webView:didFailNavigation:withError:": { types: ["void", ["id", "id", "id"]], implementation: unload },
      "webViewWebContentProcessDidTerminate:": { types: ["void", ["id"]], implementation: unload },
      "webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:": {
        types: ["id", ["id", "id", "id", "id"]],
        implementation: (_, __, action) => {
          openInBrowser(action.request.URL);
          return $();
        },
      },
      "check:": { types: ["void", ["id"]], implementation: check },
      "open:": {
        types: ["void", ["id"]],
        implementation: () => {
          check();
          if (state.kind === "up" && !loaded) load();
          $.NSApp.activateIgnoringOtherApps(true);
          window.makeKeyAndOrderFront($());
        },
      },
      "copyCommand:": {
        types: ["void", ["id"]],
        implementation: () => {
          const board = $.NSPasteboard.generalPasteboard;
          board.clearContents;
          board.setStringForType(command, "public.utf8-plain-text");
        },
      },
    },
  });

  $.NSApplication.sharedApplication;
  $.NSApp.setActivationPolicy(ACCESSORY);
  const delegate = $.WardenMenuBar.alloc.init;
  const network = $.NSURLSessionConfiguration.ephemeralSessionConfiguration;
  network.timeoutIntervalForRequest = TIMEOUT_SECONDS;
  const session = $.NSURLSession.sessionWithConfigurationDelegateDelegateQueue(network, delegate, $.NSOperationQueue.mainQueue);

  const menu = $.NSMenu.alloc.init;
  const edit = $.NSMenu.alloc.initWithTitle("Edit");
  for (const [title, action, key] of [["Undo", "undo:", "z"], ["Redo", "redo:", "Z"], ["Cut", "cut:", "x"], ["Copy", "copy:", "c"], ["Paste", "paste:", "v"], ["Select All", "selectAll:", "a"], ["Close", "performClose:", "w"]]) {
    edit.addItemWithTitleActionKeyEquivalent(title, action, key);
  }
  const holder = $.NSMenuItem.alloc.init;
  holder.submenu = edit;
  menu.addItem(holder);
  $.NSApp.mainMenu = menu;

  const screen = $.NSScreen.mainScreen;
  const space = screen.isNil() ? { width: WIDTH, height: HEIGHT + TITLE_BAR } : screen.visibleFrame.size;
  const root = $.NSView.alloc.initWithFrame(rect(0, 0, Math.min(WIDTH, space.width), Math.min(HEIGHT, space.height - TITLE_BAR)));

  const settings = $.WKWebViewConfiguration.alloc.init;
  settings.websiteDataStore = $.WKWebsiteDataStore.nonPersistentDataStore;
  settings.userContentController.addUserScript($.WKUserScript.alloc.initWithSourceInjectionTimeForMainFrameOnly(PAGE_SCRIPT, AT_DOCUMENT_START, true));
  const web = $.WKWebView.alloc.initWithFrameConfiguration(root.bounds, settings);
  web.navigationDelegate = delegate;
  web.UIDelegate = delegate;
  web.hidden = true;
  root.addSubview(web);

  const coverTitle = $.NSTextField.labelWithString("");
  coverTitle.font = $.NSFont.boldSystemFontOfSize(18);
  const coverDetail = $.NSTextField.wrappingLabelWithString("");
  coverDetail.alignment = CENTERED_TEXT;
  coverDetail.preferredMaxLayoutWidth = 460;
  const coverCommand = $.NSTextField.labelWithString(command);
  coverCommand.font = $.NSFont.monospacedSystemFontOfSizeWeight(13, 0);
  coverCommand.selectable = true;
  const copy = $.NSButton.buttonWithTitleTargetAction("Copy command", delegate, "copyCommand:");
  const cover = $.NSStackView.stackViewWithViews($([coverTitle, coverDetail, coverCommand, copy]));
  cover.orientation = VERTICAL;
  cover.alignment = CENTER_X;
  cover.spacing = 12;
  cover.translatesAutoresizingMaskIntoConstraints = false;
  root.addSubview(cover);
  cover.centerXAnchor.constraintEqualToAnchor(root.centerXAnchor).active = true;
  cover.centerYAnchor.constraintEqualToAnchor(root.centerYAnchor).active = true;

  const window = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer(root.bounds, TITLED_AND_CLOSABLE, BUFFERED, false);
  window.title = "Warden";
  window.contentView = root;
  window.releasedWhenClosed = false;
  window.collectionBehavior = MOVE_TO_ACTIVE_SPACE;
  window.center;

  const item = $.NSStatusBar.systemStatusBar.statusItemWithLength(-1);
  item.button.imagePosition = IMAGE_LEFT;
  item.button.target = delegate;
  item.button.action = "open:";

  show(state);
  check();
  $.NSTimer.scheduledTimerWithTimeIntervalTargetSelectorUserInfoRepeats(POLL_SECONDS, delegate, "check:", $(), true);
  $.NSApp.run;
}
