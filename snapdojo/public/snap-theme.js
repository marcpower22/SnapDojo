/*
  SnapDojo look for Snap!
  -----------------------
  Loaded by embed.html after Snap!'s sources and before the IDE is created.
  Re-skins Snap!'s canvas UI with the SnapDojo design tokens (styles.css :root):
  white cards (toolbar, palette, corral) on a light grey ground, deep plum ink,
  purple brand (definitiu.jpeg palette), Cabin type. Snap!'s own theme switches ("Looks" menu, saved
  settings) all land on this theme, so the editor always matches the site.
  The Snap! folder itself is not modified.
*/
(function () {
  'use strict';

  const hex = h => new Color(parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16));
  const T = {
    ground: hex('#f2f2f2'),  // --well (light grey)
    card: hex('#ffffff'),    // --card
    ink: hex('#24132e'),     // --ink
    muted: hex('#675a6e'),   // --muted
    line: hex('#e4d9ea'),    // --line
    tint: hex('#e6c4f7'),    // purple 100: inactive tabs / buttons
    wash: hex('#faf5fd'),    // selected / hover wash
    brand: hex('#c04bf2'),   // --brand
    brandInk: hex('#6d1a93'),
    good: hex('#70f63f'),
    accent: hex('#fff2c1'),  // cream
  };
  const FONT = '"Cabin", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif'; // Cabin, the brand body font, like the rest of the site

  // ---------- type ----------
  // Every Snap! font string is "<size>px <fontName>, <fontStyle>", so this font list is
  // used everywhere once it is the global family.
  MorphicPreferences.globalFontFamily = FONT;
  MorphicPreferences.menuFontName = FONT + ', sans-serif';
  MorphicPreferences.prompterFontName = FONT + ', sans-serif';
  SyntaxElementMorph.prototype.labelFontName = FONT;
  DialogBoxMorph.prototype.fontStyle = 'sans-serif';
  if (window.touchScreenSettings) {
    touchScreenSettings.globalFontFamily = FONT;
    touchScreenSettings.menuFontName = FONT + ', sans-serif';
    touchScreenSettings.prompterFontName = FONT + ', sans-serif';
  }

  // ---------- design (shapes) ----------
  function design() {
    MorphicPreferences.isFlat = true;
    IDE_Morph.prototype.scriptsPaneTexture = null;
    SyntaxElementMorph.prototype.contrast = 20;
    DialogBoxMorph.prototype.corner = 14;
    DialogBoxMorph.prototype.padding = 14;
    PushButtonMorph.prototype.corner = 8;
  }

  // ---------- theme (colors) ----------
  function theme() {
    const P = IDE_Morph.prototype;
    P.isBright = true;

    PushButtonMorph.prototype.outlineColor = T.card;
    PushButtonMorph.prototype.outlineGradient = false;
    PushButtonMorph.prototype.color = T.tint;
    PushButtonMorph.prototype.highlightColor = T.line;
    PushButtonMorph.prototype.pressColor = T.brand;
    PushButtonMorph.prototype.labelColor = T.ink;

    SpriteMorph.prototype.paletteColor = T.card;
    SpriteMorph.prototype.paletteTextColor = T.ink;
    StageMorph.prototype.paletteColor = T.card;
    StageMorph.prototype.paletteTextColor = T.ink;
    SpriteMorph.prototype.sliderColor = T.line;

    P.buttonContrast = 30;
    P.backgroundColor = T.line;  // 1px gaps between panes read as the site's hairlines
    P.frameColor = T.card;       // control bar, sprite bar
    P.groupColor = T.ground;     // scripting area, categories, corral: the light grey "desk"
    P.sliderColor = T.line;
    P.buttonLabelColor = T.ink;
    P.tabColors = [T.tint, T.wash, T.ground];  // inactive, hover, active (joins the scripts pane)
    P.rotationStyleColors = P.tabColors;
    P.appModeColor = T.ground;
    P.padding = 1;

    [SpriteIconMorph, CostumeIconMorph, SoundIconMorph, TurtleIconMorph, SceneIconMorph]
      .forEach(M => { if (M) M.prototype.labelColor = T.ink; });

    DialogBoxMorph.prototype.color = T.card;
    DialogBoxMorph.prototype.titleBarColor = T.brandInk; // purple bar, white title
    DialogBoxMorph.prototype.titleTextColor = T.card;

    ScriptsMorph.prototype.feedbackColor = T.brand;
  }

  // Snap!'s own switches (startup defaults, saved settings, the "Looks" menu) all apply ours
  IDE_Morph.prototype.setDefaultDesign = design;
  IDE_Morph.prototype.setFlatDesign = design;
  IDE_Morph.prototype.setDefaultTheme = theme;
  IDE_Morph.prototype.setBrightTheme = theme;
  design();
  theme();

  // IDE_Morph.init hard-sets the global font to Helvetica: put ours back right after
  const ideInit = IDE_Morph.prototype.init;
  IDE_Morph.prototype.init = function (...args) {
    ideInit.apply(this, args);
    MorphicPreferences.globalFontFamily = FONT;
  };

  // menus: white card, hairline border, cream hover, purple press
  const menuInit = MenuMorph.prototype.init;
  MenuMorph.prototype.init = function (...args) {
    menuInit.apply(this, args);
    this.borderColor = MENU_EDGE;
  };
  const MENU_EDGE = hex('#e6c4f7'); // a step darker than --line: menus float over white panes
  const createItems = MenuMorph.prototype.createItems;
  MenuMorph.prototype.createItems = function () {
    createItems.call(this);
    this.color = T.card;
    this.borderColor = MENU_EDGE;
    if (!this.isListContents) this.edge = 6;
    this.items.forEach(item => {
      if (item instanceof MenuItemMorph) {
        item.highlightColor = T.accent;
        item.pressColor = T.brand;
      }
    });
  };
  MenuItemMorph.prototype.labelColor = T.ink;

  // the world behind everything (only visible while Snap! starts up)
  const worldInit = WorldMorph.prototype.init;
  WorldMorph.prototype.init = function (...args) {
    worldInit.apply(this, args);
    this.color = T.ground;
  };

  window.SnapDojoTheme = { tokens: T, font: FONT };
})();
