/**
 * Heralds AI Custom Shirt Designer - Prompt Construction & Validation Utility
 */

const GARMENT_TYPES = ['Shirt', 'T-Shirt'];
const SHIRT_STYLES = ['Formal', 'Casual', 'Oxford', 'Linen', 'Cuban', 'Overshirt'];
const TSHIRT_STYLES = ['Classic Crew', 'Relaxed Heavyweight', 'Streetwear Boxy', 'Smart Minimal'];
const SLEEVE_TYPES = ['Short Sleeve', 'Long Sleeve'];
const SHIRT_COLLARS = ['Classic', 'Button-Down', 'Spread', 'Mandarin', 'Cuban', 'Normal Collar', 'Chinese Collar'];
const TSHIRT_COLLARS = ['Crew Neck', 'V-Neck', 'Mock Neck', 'Henley'];
const FIT_TYPES = ['Slim Fit', 'Regular Fit', 'Relaxed Fit', 'Oversized', 'Oversized Fit'];
const POCKET_TYPES = ['No Pocket', 'Single Pocket', 'Double Pocket', 'Without Pocket', 'With Pocket'];
const BUTTON_STYLES = ['Standard', 'Contrast', 'Hidden'];
const HEM_STYLES = ['Curved', 'Straight'];
const FABRIC_TYPES = ['Cotton', 'Linen', 'Oxford', 'Polyester Blend', 'Other'];
const PATTERN_TYPES = ['Plain', 'Striped', 'Checked', 'Floral', 'Geometric', 'Custom'];
const PRINT_PLACEMENTS = ['Front', 'Back', 'Both Front and Back'];
const PRINT_POSITIONS = [
  'Left Chest',
  'Right Chest',
  'Centre Chest',
  'Lower Front',
  'Upper Back',
  'Centre Back',
  'Full Back',
  'Sleeve',
  'Custom Position'
];
const PRINT_SIZES = ['Small', 'Medium', 'Large', 'Full Size', 'Custom Dimensions'];

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

function sanitizeText(value, maxLen = 500) {
  if (typeof value !== 'string') return '';
  return value.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function normalizeColorInput(colorObj, fallbackLabel = 'White', fallbackHex = '#FFFFFF') {
  if (!colorObj) {
    return { label: fallbackLabel, hex: fallbackHex };
  }
  if (typeof colorObj === 'string') {
    const trimmed = colorObj.trim();
    if (HEX_COLOR_RE.test(trimmed)) {
      return { label: trimmed, hex: trimmed.toUpperCase() };
    }
    return { label: sanitizeText(trimmed, 40) || fallbackLabel, hex: fallbackHex };
  }
  const hex = HEX_COLOR_RE.test(colorObj.hex || '') ? colorObj.hex.toUpperCase() : fallbackHex;
  const label = sanitizeText(colorObj.label || '', 40) || hex;
  return { label, hex };
}

function describeColor(colorObj) {
  if (!colorObj) return '';
  const { label, hex } = colorObj;
  if (!label || label.toUpperCase() === hex.toUpperCase()) {
    return `solid color (${hex})`;
  }
  return `${label} (${hex})`;
}

/**
 * Validates and sanitizes incoming customization, print placement, and selected print metadata.
 */
function validateCustomizationPayload(rawOptions = {}, rawPrint = {}, rawSelectedPrint = null) {
  const errors = [];

  if (!rawOptions || typeof rawOptions !== 'object') {
    return { valid: false, errors: ['Missing customization options.'], sanitized: null };
  }

  const garmentType = GARMENT_TYPES.includes(rawOptions.garmentType) ? rawOptions.garmentType : 'Shirt';
  const isShirt = garmentType === 'Shirt';

  const validStyles = isShirt ? SHIRT_STYLES : TSHIRT_STYLES;
  const style = validStyles.includes(rawOptions.shirtStyle)
    ? rawOptions.shirtStyle
    : validStyles[0];

  const sleeveType = SLEEVE_TYPES.includes(rawOptions.sleeveType) ? rawOptions.sleeveType : 'Short Sleeve';

  const validCollars = isShirt ? SHIRT_COLLARS : TSHIRT_COLLARS;
  const collarType = validCollars.includes(rawOptions.collarType)
    ? rawOptions.collarType
    : validCollars[0];

  const fitType = FIT_TYPES.includes(rawOptions.fitType) ? rawOptions.fitType : 'Regular Fit';
  const pocket = POCKET_TYPES.includes(rawOptions.pocket) ? rawOptions.pocket : 'No Pocket';
  const buttons = isShirt && BUTTON_STYLES.includes(rawOptions.buttons) ? rawOptions.buttons : 'Standard';
  const hemStyle = isShirt && HEM_STYLES.includes(rawOptions.hemStyle) ? rawOptions.hemStyle : 'Curved';
  const fabric = FABRIC_TYPES.includes(rawOptions.fabric) ? rawOptions.fabric : 'Cotton';
  const customFabricNote = fabric === 'Other' ? sanitizeText(rawOptions.customFabricNote, 80) : '';
  const pattern = PATTERN_TYPES.includes(rawOptions.pattern) ? rawOptions.pattern : 'Plain';

  const mainColor = normalizeColorInput(
    rawOptions.colors?.main || { label: rawOptions.shirtColorName, hex: rawOptions.shirtColor },
    'White',
    '#FFFFFF'
  );
  const secondaryColor = normalizeColorInput(rawOptions.colors?.secondary, mainColor.label, mainColor.hex);
  const collarColor = normalizeColorInput(rawOptions.colors?.collar, mainColor.label, mainColor.hex);
  const sleeveColor = normalizeColorInput(rawOptions.colors?.sleeve, mainColor.label, mainColor.hex);
  const pocketColor = normalizeColorInput(rawOptions.colors?.pocket, mainColor.label, mainColor.hex);
  const buttonColor = normalizeColorInput(rawOptions.colors?.button, 'Pearl White', '#F5F5F5');

  const customDescription = sanitizeText(rawOptions.customDescription || rawOptions.extraNotes || '', 600);

  const selectedPrint = rawSelectedPrint && rawSelectedPrint.id
    ? {
        id: Number(rawSelectedPrint.id),
        name: sanitizeText(rawSelectedPrint.name || '', 120),
        description: sanitizeText(rawSelectedPrint.description || '', 200)
      }
    : null;

  const hasArtwork = Boolean(rawPrint?.hasLogo) || Boolean(selectedPrint);
  const rawPlacements = Array.isArray(rawPrint?.placements) ? rawPrint.placements : [];
  const placements = rawPlacements.filter(p => PRINT_PLACEMENTS.includes(p));
  const printPosition = PRINT_POSITIONS.includes(rawPrint?.position) ? rawPrint.position : 'Left Chest';
  const printSize = PRINT_SIZES.includes(rawPrint?.size) ? rawPrint.size : 'Medium';

  let widthCm = null;
  let heightCm = null;
  if (printSize === 'Custom Dimensions' && hasArtwork) {
    widthCm = Number(rawPrint?.widthCm);
    heightCm = Number(rawPrint?.heightCm);
    if (!Number.isFinite(widthCm) || widthCm < 1 || widthCm > 80) {
      errors.push('Custom print width must be between 1 and 80 cm.');
    }
    if (!Number.isFinite(heightCm) || heightCm < 1 || heightCm > 80) {
      errors.push('Custom print height must be between 1 and 80 cm.');
    }
  }

  const printInstructions = sanitizeText(rawPrint?.instructions || '', 400);

  if (errors.length > 0) {
    return { valid: false, errors, sanitized: null };
  }

  return {
    valid: true,
    errors: [],
    sanitized: {
      options: {
        garmentType,
        shirtStyle: style,
        sleeveType,
        collarType,
        fitType,
        pocket,
        buttons,
        hemStyle,
        fabric,
        customFabricNote,
        pattern,
        colors: {
          main: mainColor,
          secondary: secondaryColor,
          collar: collarColor,
          sleeve: sleeveColor,
          pocket: pocketColor,
          button: buttonColor
        },
        customDescription
      },
      printConfig: {
        hasLogo: Boolean(rawPrint?.hasLogo),
        hasArtwork,
        placements: placements.length > 0 ? placements : ['Front'],
        position: printPosition,
        size: printSize,
        widthCm,
        heightCm,
        instructions: printInstructions
      },
      selectedPrint
    }
  };
}

/**
 * Constructs a detailed English product-photography prompt for Cloudflare FLUX.1-schnell.
 * Supports separate 'front' and 'back' views and prepares realistic fabric surfaces for print compositing.
 */
function buildGarmentPrompt(sanitizedOptions, printConfig = {}, view = 'front', selectedPrint = null) {
  const {
    garmentType,
    shirtStyle,
    sleeveType,
    collarType,
    fitType,
    pocket,
    buttons,
    hemStyle,
    fabric,
    customFabricNote,
    pattern,
    colors,
    customDescription
  } = sanitizedOptions;

  const isShirt = garmentType === 'Shirt';
  const isBackView = view === 'back';

  const garmentNoun = isShirt
    ? `men's ${shirtStyle.toLowerCase()} button-up shirt`
    : `men's ${shirtStyle.toLowerCase()} t-shirt`;

  const fabricDesc = fabric === 'Other' && customFabricNote
    ? `${customFabricNote} fabric with authentic woven texture and natural cloth drape`
    : `${fabric.toLowerCase()} fabric with realistic woven textile grain, natural soft folds, and subtle garment creases`;

  const patternDesc = pattern === 'Plain'
    ? 'clean solid unpatterned finish'
    : pattern === 'Custom'
      ? 'subtle bespoke designer weave'
      : `${pattern.toLowerCase()} pattern`;

  const colorParts = [`primary body color ${describeColor(colors.main)}`];
  if (colors.secondary.hex !== colors.main.hex) {
    colorParts.push(`secondary accent details in ${describeColor(colors.secondary)}`);
  }
  if (colors.collar.hex !== colors.main.hex) {
    colorParts.push(`contrast ${isShirt ? 'collar' : 'neckline ribbing'} in ${describeColor(colors.collar)}`);
  } else {
    colorParts.push(`matching ${isShirt ? 'collar' : 'neckline'} color`);
  }
  if (colors.sleeve.hex !== colors.main.hex) {
    colorParts.push(`contrast sleeves in ${describeColor(colors.sleeve)}`);
  }

  const detailParts = [
    `${fitType.toLowerCase()} silhouette`,
    `${sleeveType.toLowerCase()}`,
    `${collarType.toLowerCase()} ${isShirt ? 'collar' : 'neckline'}`
  ];

  if (!isBackView) {
    if (pocket === 'No Pocket' || pocket === 'Without Pocket') {
      detailParts.push('clean chest with no pockets');
    } else if (pocket === 'Single Pocket' || pocket === 'With Pocket') {
      const pocketColorNote = colors.pocket.hex !== colors.main.hex
        ? ` in contrast ${describeColor(colors.pocket)}`
        : '';
      detailParts.push(`one neatly stitched left chest pocket${pocketColorNote}`);
    } else if (pocket === 'Double Pocket') {
      const pocketColorNote = colors.pocket.hex !== colors.main.hex
        ? ` in contrast ${describeColor(colors.pocket)}`
        : '';
      detailParts.push(`two symmetrical chest pockets${pocketColorNote}`);
    }

    if (isShirt) {
      if (buttons === 'Hidden') {
        detailParts.push('concealed hidden button placket');
      } else if (buttons === 'Contrast') {
        detailParts.push(`full front placket with contrast buttons in ${describeColor(colors.button)}`);
      } else {
        detailParts.push(`full front placket with standard buttons in ${describeColor(colors.button)}`);
      }
      detailParts.push(`${hemStyle.toLowerCase()} bottom hem`);
    }
  } else {
    detailParts.push('clean rear panel with tailored shoulder yoke and subtle back box pleat');
    if (isShirt) {
      detailParts.push(`${hemStyle.toLowerCase()} bottom hem`);
    }
  }

  const viewInstruction = isBackView
    ? 'straight-on centered rear back view showing the back of the garment clearly with realistic fabric folds, no buttons on the back'
    : 'straight-on centered front-facing view showing all front collar, placket, pocket, sleeve, and natural cloth fold details clearly';

  const parts = [
    `Professional e-commerce studio product photograph of a single ${garmentNoun}`,
    viewInstruction,
    detailParts.join(', '),
    `crafted from ${fabricDesc}`,
    `${patternDesc}`,
    colorParts.join(', ')
  ];

  if (customDescription) {
    parts.push(`custom design specifications: ${customDescription}`);
  }

  if (printConfig && (printConfig.hasArtwork || printConfig.hasLogo || selectedPrint)) {
    const wantsFront = printConfig.placements.includes('Front') || printConfig.placements.includes('Both Front and Back');
    const wantsBack = printConfig.placements.includes('Back') || printConfig.placements.includes('Both Front and Back');
    if ((!isBackView && wantsFront) || (isBackView && wantsBack)) {
      const sizeNote = printConfig.size === 'Custom Dimensions' && printConfig.widthCm && printConfig.heightCm
        ? `${printConfig.widthCm}cm by ${printConfig.heightCm}cm`
        : printConfig.size.toLowerCase();
      parts.push(
        `prepare the ${printConfig.position.toLowerCase()} (${sizeNote} print zone) with natural fabric folds and lighting ready for seamless garment printing without generating random logos, graphics, or text on the fabric`
      );
    }
  }

  const modelGuard = /human|model|person|man wearing/i.test(customDescription)
    ? ''
    : 'ghost mannequin flat studio presentation with no human model, no hands,';

  parts.push(
    `${modelGuard} crisp tailored seams, soft directional studio lighting casting natural depth in fabric folds, clean neutral light grey seamless backdrop, high-resolution commercial fashion photography, no random text, no watermarks, no extra items`
  );

  return parts.filter(Boolean).join(', ');
}

module.exports = {
  GARMENT_TYPES,
  SHIRT_STYLES,
  TSHIRT_STYLES,
  SLEEVE_TYPES,
  SHIRT_COLLARS,
  TSHIRT_COLLARS,
  FIT_TYPES,
  POCKET_TYPES,
  BUTTON_STYLES,
  HEM_STYLES,
  FABRIC_TYPES,
  PATTERN_TYPES,
  PRINT_PLACEMENTS,
  PRINT_POSITIONS,
  PRINT_SIZES,
  validateCustomizationPayload,
  buildGarmentPrompt
};
