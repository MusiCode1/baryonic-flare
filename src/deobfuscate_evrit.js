const fs = require("fs");
const parser = require("@babel/parser");
const traverse = require("@babel/traverse").default;
const generate = require("@babel/generator").default;
const t = require("@babel/types");

/**
 * FULL AUTO DEOBFUSCATOR (GOLDEN VERSION)
 * 1. Finds the large Strings Array (Heuristic: >500 elements).
 * 2. Finds the Rotation IIFE and executes it (Heuristic: Call(Array, Number)).
 * 3. Finds the Getter function and Offset (Heuristic: -= val or = val - num).
 * 4. Finds Global Aliases for the Getter (Iterative flow analysis).
 * 5. Inlines all strings using aliases (and scope-based local aliases).
 * 6. Inlines Module Exports (supports direct assignments and webpack 'd' getters).
 * 7. Constant Propagation for literals.
 */

const path = require("path");
const INPUT_FILE = process.argv[2] || "../site_source/main.v1.original.js";
const inputDir = path.dirname(INPUT_FILE);
const inputBase = path.basename(INPUT_FILE, path.extname(INPUT_FILE));
const OUTPUT_FILE =
  process.argv[3] || path.join(inputDir, `${inputBase}.deobfuscated.js`);

console.log(`Reading ${INPUT_FILE}...`);
const code = fs.readFileSync(INPUT_FILE, "utf-8");
const ast = parser.parse(code, { sourceType: "module" });

let stringsArray = [];
let stringsArrayName = null;
let offset = 0;
let getterName = null;
let rotationAmount = 0;

// 1. Find Strings Array
console.log("Searching for Strings Array...");
traverse(ast, {
  VariableDeclarator(path) {
    if (t.isArrayExpression(path.node.init)) {
      if (path.node.init.elements.length > 500) {
        stringsArray = path.node.init.elements.map((el) =>
          el ? el.value : null
        );
        stringsArrayName = path.node.id.name;
        console.log(
          `Found Array: ${stringsArrayName} (${stringsArray.length} items)`
        );
        path.stop();
      }
    }
  },
});

if (!stringsArrayName) {
  console.error("Could not find strings array!");
  process.exit(1);
}

// 2. Find Rotation Logic & Getter
console.log("Analyzing Rotation and Getter...");

function checkGetterCandidate(path, foundOffset) {
  const func = path.getFunctionParent();
  if (func) {
    let accessesArray = false;
    func.traverse({
      MemberExpression(memPath) {
        if (
          t.isIdentifier(memPath.node.object) &&
          memPath.node.object.name === stringsArrayName
        ) {
          accessesArray = true;
        }
      },
    });

    if (accessesArray) {
      offset = foundOffset;
      const decl = func.parentPath;
      if (decl.isVariableDeclarator()) {
        getterName = decl.node.id.name;
      } else if (func.isFunctionDeclaration()) {
        getterName = func.node.id.name;
      }
      console.log(`Found Getter: ${getterName}, Offset: ${offset}`);
      path.stop();
    }
  }
}

traverse(ast, {
  AssignmentExpression(path) {
    if (path.node.operator === "-=" && t.isNumericLiteral(path.node.right)) {
      checkGetterCandidate(path, path.node.right.value);
    }
    if (
      path.node.operator === "=" &&
      t.isBinaryExpression(path.node.right) &&
      path.node.right.operator === "-"
    ) {
      if (t.isNumericLiteral(path.node.right.right)) {
        checkGetterCandidate(path, path.node.right.right.value);
      }
    }
  },
});

traverse(ast, {
  CallExpression(path) {
    const args = path.node.arguments;
    if (
      args.length === 2 &&
      t.isIdentifier(args[0]) &&
      args[0].name === stringsArrayName &&
      t.isNumericLiteral(args[1])
    ) {
      rotationAmount = args[1].value;
      console.log(`Found Rotation: ${rotationAmount}`);
      path.stop();
    }
  },
});

if (!getterName) {
  console.error("Could not find getter!");
}

if (rotationAmount > 0) {
  console.log(`Rotating array by ${rotationAmount}...`);
  for (let i = 0; i < rotationAmount; i++) {
    stringsArray.push(stringsArray.shift());
  }
}

// 3.5 Global Alias Tracking
let getterAliases = new Set([getterName]);
console.log("Tracing Getter Aliases...");
let aliasChanged = true;
while (aliasChanged) {
  aliasChanged = false;
  traverse(ast, {
    VariableDeclarator(path) {
      if (path.node.init && t.isIdentifier(path.node.init)) {
        if (getterAliases.has(path.node.init.name)) {
          if (!getterAliases.has(path.node.id.name)) {
            getterAliases.add(path.node.id.name);
            aliasChanged = true;
          }
        }
      }
    },
    AssignmentExpression(path) {
      if (
        t.isIdentifier(path.node.right) &&
        getterAliases.has(path.node.right.name)
      ) {
        if (t.isIdentifier(path.node.left)) {
          if (!getterAliases.has(path.node.left.name)) {
            getterAliases.add(path.node.left.name);
            aliasChanged = true;
          }
        }
      }
    },
  });
}
console.log(
  `Found ${getterAliases.size} aliases for ${getterName}:`,
  Array.from(getterAliases)
);

// 4. Analysis & Inlining
let moduleExports = new Map();

function analyzeModuleExports(funcNode) {
  const params = funcNode.params;
  if (params.length < 2) return {};
  const exportsName = params[1].name;
  const exportsMap = {};
  const body = funcNode.body;

  if (t.isBlockStatement(body)) {
    body.body.forEach((stmt) => {
      // exports.key = val
      if (
        t.isExpressionStatement(stmt) &&
        t.isAssignmentExpression(stmt.expression)
      ) {
        const left = stmt.expression.left;
        const right = stmt.expression.right;
        if (
          t.isMemberExpression(left) &&
          t.isIdentifier(left.object) &&
          left.object.name === exportsName
        ) {
          let key = null;
          if (t.isIdentifier(left.property) && !left.computed)
            key = left.property.name;
          if (t.isStringLiteral(left.property)) key = left.property.value;
          if (key && t.isLiteral(right)) exportsMap[key] = right.value;
        }
      }
      // require.d(exports, "key", function() { return val; })
      if (
        t.isExpressionStatement(stmt) &&
        t.isCallExpression(stmt.expression)
      ) {
        const args = stmt.expression.arguments;
        if (
          t.isMemberExpression(stmt.expression.callee) &&
          t.isIdentifier(stmt.expression.callee.property) &&
          stmt.expression.callee.property.name === "d" &&
          args.length === 3 &&
          t.isIdentifier(args[0]) &&
          args[0].name === exportsName &&
          t.isStringLiteral(args[1])
        ) {
          const key = args[1].value;
          const getterFunc = args[2];

          if (
            t.isFunctionExpression(getterFunc) ||
            t.isArrowFunctionExpression(getterFunc)
          ) {
            const returnStmt = getterFunc.body.body.find((s) =>
              t.isReturnStatement(s)
            );
            if (returnStmt && t.isLiteral(returnStmt.argument)) {
              exportsMap[key] = returnStmt.argument.value;
            }
          }
        }
      }
    });
  }
  return exportsMap;
}

// Pre-scan modules
traverse(ast, {
  ObjectProperty(path) {
    if (
      t.isNumericLiteral(path.node.key) &&
      (t.isFunctionExpression(path.node.value) ||
        t.isArrowFunctionExpression(path.node.value))
    ) {
      const moduleId = path.node.key.value;
      const exports = analyzeModuleExports(path.node.value);
      if (Object.keys(exports).length > 0) {
        moduleExports.set(moduleId, exports);
      }
    }
  },
});
console.log(`Found ${moduleExports.size} constant modules.`);

// MAIN TRANSFORMATION LOOP
let hasChanges = true;
let loop = 0;

while (hasChanges && loop < 15) {
  loop++;
  let changes = 0;

  // Refresh modules
  if (loop > 1) {
    moduleExports.clear();
    traverse(ast, {
      ObjectProperty(path) {
        if (
          t.isNumericLiteral(path.node.key) &&
          (t.isFunctionExpression(path.node.value) ||
            t.isArrowFunctionExpression(path.node.value))
        ) {
          const moduleId = path.node.key.value;
          const exports = analyzeModuleExports(path.node.value);
          if (Object.keys(exports).length > 0) {
            moduleExports.set(moduleId, exports);
          }
        }
      },
    });
  }

  traverse(ast, {
    // 1. String Inlining
    CallExpression(path) {
      const { callee, arguments: args } = path.node;
      let isGetter = false;
      if (t.isIdentifier(callee) && getterAliases.has(callee.name)) {
        isGetter = true;
      }
      if (isGetter && args.length === 1 && t.isNumericLiteral(args[0])) {
        const idx = args[0].value - offset;
        if (stringsArray[idx]) {
          path.replaceWith(t.stringLiteral(stringsArray[idx]));
          changes++;
        }
      }
    },

    // 2. Simple Constant Propagation (for module return values)
    VariableDeclarator(path) {
      if (t.isIdentifier(path.node.id) && t.isLiteral(path.node.init)) {
        const binding = path.scope.getBinding(path.node.id.name);
        if (binding && binding.constant && binding.referencePaths) {
          for (const refPath of binding.referencePaths) {
            if (
              !t.isLiteral(refPath.node) &&
              !refPath.parentPath.isAssignmentExpression()
            ) {
              refPath.replaceWith(path.node.init);
              changes++;
            }
          }
        }
      }
    },

    // 3. Module Inlining
    MemberExpression(path) {
      const obj = path.node.object;
      const prop = path.node.property;
      if (t.isIdentifier(obj)) {
        const binding = path.scope.getBinding(obj.name);
        if (binding && binding.path.isVariableDeclarator()) {
          const init = binding.path.node.init;
          if (
            init &&
            t.isCallExpression(init) &&
            init.arguments.length === 1 &&
            t.isNumericLiteral(init.arguments[0])
          ) {
            const moduleId = init.arguments[0].value;
            if (moduleExports.has(moduleId)) {
              let key = null;
              if (!path.node.computed && t.isIdentifier(prop)) key = prop.name;
              if (path.node.computed && t.isStringLiteral(prop))
                key = prop.value;

              if (key) {
                const val = moduleExports.get(moduleId)[key];
                if (val !== undefined) {
                  path.replaceWith(
                    typeof val === "string"
                      ? t.stringLiteral(val)
                      : typeof val === "number"
                      ? t.numericLiteral(val)
                      : typeof val === "boolean"
                      ? t.booleanLiteral(val)
                      : t.nullLiteral()
                  );
                  changes++;
                }
              }
            }
          }
        }
      }
    },
  });

  console.log(`Loop ${loop}: ${changes} changes`);
  hasChanges = changes > 0;
}

console.log("Generating Output...");
const output = generate(ast);
fs.writeFileSync(OUTPUT_FILE, output.code);
console.log(`Done! Saved to ${OUTPUT_FILE}`);
