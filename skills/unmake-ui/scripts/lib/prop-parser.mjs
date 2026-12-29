// TypeScript AST Prop & Default Extractor for unmake-ui v4.0 Live Studio (by Pranav / @pranavk429).
// Parses the REAL component .tsx file so the Studio Tweaks drawer is always 100% in sync.
import ts from 'typescript';

const EXCLUDED_PROPS = new Set([
  'className',
  'style',
  'children',
  'key',
  'ref',
  'time',
  'paused',
  'reducedMotion',
  'ariaLabel',
  'aria-label',
]);

function isColorProp(name, defaultValue) {
  if (typeof defaultValue === 'string' && /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(defaultValue.trim())) {
    return true;
  }
  return /(?:color|tint|accent|bg|background|glow|rim|highlight|shadowColor)$/i.test(name);
}

function evalLiteralNode(node) {
  if (!node) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isNumericLiteral(node)) return Number(node.text);
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isPrefixUnaryExpression(node) && ts.isNumericLiteral(node.operand)) {
    const val = Number(node.operand.text);
    if (node.operator === ts.SyntaxKind.MinusToken) return -val;
    if (node.operator === ts.SyntaxKind.PlusToken) return val;
  }
  return undefined;
}

function extractJsDoc(node, sourceText) {
  const ranges = ts.getLeadingCommentRanges(sourceText, node.pos) || [];
  for (let i = ranges.length - 1; i >= 0; i--) {
    const raw = sourceText.slice(ranges[i].pos, ranges[i].end);
    if (raw.startsWith('/**')) {
      return raw
        .replace(/^\/\*\*/, '')
        .replace(/\*\/$/, '')
        .split('\n')
        .map((line) => line.replace(/^\s*\*\s?/, '').trim())
        .filter((line) => line && !line.startsWith('@'))
        .join(' ')
        .trim();
    }
  }
  return '';
}

function extractDestructuredDefaults(sourceFile) {
  const defaults = new Map();
  let componentName = null;

  function inspectParams(params, fnName) {
    if (!params || params.length === 0) return;
    const first = params[0];
    if (first && ts.isObjectBindingPattern(first.name)) {
      if (fnName && /^[A-Z]/.test(fnName) && !componentName) componentName = fnName;
      for (const el of first.name.elements) {
        const propName = el.propertyName
          ? ts.isIdentifier(el.propertyName) || ts.isStringLiteral(el.propertyName)
            ? el.propertyName.text
            : null
          : ts.isIdentifier(el.name)
            ? el.name.text
            : null;
        if (propName && el.initializer) {
          const val = evalLiteralNode(el.initializer);
          if (val !== undefined) defaults.set(propName, val);
        }
      }
    }
  }

  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name) {
      const name = node.name.text;
      if (/^[A-Z]/.test(name)) {
        if (!componentName) componentName = name;
        inspectParams(node.parameters, name);
      }
    } else if (ts.isVariableStatement(node)) {
      for (const decl of node.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && /^[A-Z]/.test(decl.name.text) && decl.initializer) {
          const init = decl.initializer;
          if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) {
            if (!componentName) componentName = decl.name.text;
            inspectParams(init.parameters, decl.name.text);
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }

  visit(sourceFile);
  return { componentName, defaults };
}

function inferNumberRange(name, defaultValue) {
  const def = typeof defaultValue === 'number' && Number.isFinite(defaultValue) ? defaultValue : 1;
  const low = name.toLowerCase();
  if (/opacity|alpha|metalness|roughness|intensity|strength|dispersion|refraction/.test(low)) {
    return { min: 0, max: Math.max(2, def * 2), step: 0.01 };
  }
  if (/speed|scale|zoom|rate|multiplier/.test(low)) {
    return { min: 0, max: Math.max(3, def * 2.5), step: 0.05 };
  }
  if (/width|height|size|radius|padding|gap|blur|spread/.test(low)) {
    return { min: 0, max: Math.max(100, Math.round(def * 2)), step: 1 };
  }
  if (/ms|duration|delay/.test(low)) {
    return { min: 50, max: Math.max(5000, Math.round(def * 2)), step: 10 };
  }
  const span = Math.max(1, Math.abs(def) * 2);
  return {
    min: def < 0 ? def * 2 : 0,
    max: def === 0 ? 10 : Math.ceil(span * 10) / 10,
    step: Number.isInteger(def) && Math.abs(def) >= 10 ? 1 : 0.05,
  };
}

function classifyPropertyType(typeNode, name, defaultValue) {
  if (!typeNode) return null;

  // Exclude functions/callbacks
  if (ts.isFunctionTypeNode(typeNode)) return null;
  if (ts.isParenthesizedTypeNode(typeNode)) return classifyPropertyType(typeNode.type, name, defaultValue);

  if (typeNode.kind === ts.SyntaxKind.BooleanKeyword) {
    return { type: 'boolean', defaultValue: typeof defaultValue === 'boolean' ? defaultValue : false };
  }
  if (typeNode.kind === ts.SyntaxKind.NumberKeyword) {
    const num = typeof defaultValue === 'number' ? defaultValue : 1;
    return { type: 'number', defaultValue: num, ...inferNumberRange(name, num) };
  }
  if (typeNode.kind === ts.SyntaxKind.StringKeyword) {
    const str = typeof defaultValue === 'string' ? defaultValue : '';
    if (isColorProp(name, str)) {
      return { type: 'color', defaultValue: /^#/.test(str) ? str : '#38bdf8' };
    }
    return { type: 'string', defaultValue: str };
  }
  if (ts.isUnionTypeNode(typeNode)) {
    const nonNullTypes = typeNode.types.filter(
      (t) => t.kind !== ts.SyntaxKind.UndefinedKeyword && t.kind !== ts.SyntaxKind.NullKeyword,
    );
    if (nonNullTypes.some((t) => ts.isFunctionTypeNode(t))) return null;
    const stringLiterals = nonNullTypes
      .filter((t) => ts.isLiteralTypeNode(t) && ts.isStringLiteral(t.literal))
      .map((t) => t.literal.text);
    if (stringLiterals.length > 0 && stringLiterals.length === nonNullTypes.length) {
      return {
        type: 'enum',
        options: stringLiterals,
        defaultValue: stringLiterals.includes(defaultValue) ? defaultValue : stringLiterals[0],
      };
    }
    if (nonNullTypes.length === 1) {
      return classifyPropertyType(nonNullTypes[0], name, defaultValue);
    }
  }
  return null;
}

/**
 * Parses a React TypeScript component source file and returns:
 *   { componentName, propsInterfaceName, controls: [...] }
 */
export function parseComponentProps(sourceText, fallbackName = 'Component') {
  const sourceFile = ts.createSourceFile('Component.tsx', String(sourceText || ''), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const { componentName: detectedName, defaults } = extractDestructuredDefaults(sourceFile);

  let propsInterface = null;
  ts.forEachChild(sourceFile, (node) => {
    if (ts.isInterfaceDeclaration(node)) {
      const n = node.name.text;
      if (n.endsWith('Props')) {
        if (!propsInterface || (detectedName && n === `${detectedName}Props`)) {
          propsInterface = node;
        }
      }
    }
  });

  const controls = [];
  if (propsInterface) {
    for (const member of propsInterface.members) {
      if (!ts.isPropertySignature(member) || !member.name) continue;
      const name = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name) ? member.name.text : null;
      if (!name || EXCLUDED_PROPS.has(name) || /^on[A-Z]/.test(name)) continue;

      const defaultVal = defaults.has(name) ? defaults.get(name) : undefined;
      const spec = classifyPropertyType(member.type, name, defaultVal);
      if (!spec) continue;

      controls.push({
        name,
        ...spec,
        description: extractJsDoc(member, sourceText),
      });
    }
  }

  return {
    componentName: detectedName || (propsInterface ? propsInterface.name.text.replace(/Props$/, '') : fallbackName),
    propsInterfaceName: propsInterface ? propsInterface.name.text : null,
    controls,
  };
}
