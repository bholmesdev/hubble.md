const hooks = new Set(["useMemo", "useCallback"]);

const nameOf = (node) => (node.type === "Identifier" ? node.name : node.value);

export default {
	meta: {
		type: "problem",
		schema: [],
		messages: {
			hook: "React's {{name}} hook is disabled in application code. Let React Compiler handle memoization.",
			reexport:
				"A wildcard React re-export exposes memoization hooks in application code.",
		},
	},
	create(context) {
		function checkHook(node) {
			const name = nameOf(node);
			if (hooks.has(name)) {
				context.report({ node, messageId: "hook", data: { name } });
			}
		}

		function checkReference(identifier) {
			const parent = identifier.parent;
			if (parent.type === "MemberExpression" && parent.object === identifier) {
				if (!parent.computed || parent.property.type === "Literal") {
					checkHook(parent.property);
				}
			}
			if (
				parent.type === "VariableDeclarator" &&
				parent.init === identifier &&
				parent.id.type === "ObjectPattern"
			) {
				for (const property of parent.id.properties) {
					if (
						property.type === "Property" &&
						(!property.computed || property.key.type === "Literal")
					) {
						checkHook(property.key);
					}
				}
			}
		}

		return {
			ImportDeclaration(node) {
				if (node.source.value !== "react" || node.importKind === "type") return;
				for (const binding of context.sourceCode.getDeclaredVariables(node)) {
					const specifier = binding.defs[0].node;
					if (
						specifier.type === "ImportSpecifier" &&
						nameOf(specifier.imported) !== "default"
					) {
						if (specifier.importKind !== "type") checkHook(specifier.imported);
						continue;
					}
					for (const { identifier } of binding.references)
						checkReference(identifier);
				}
			},
			ExportNamedDeclaration(node) {
				if (node.source?.value !== "react" || node.exportKind === "type")
					return;
				for (const specifier of node.specifiers) {
					if (specifier.exportKind !== "type") checkHook(specifier.local);
				}
			},
			ExportAllDeclaration(node) {
				if (node.source.value === "react" && node.exportKind !== "type") {
					context.report({ node: node.source, messageId: "reexport" });
				}
			},
		};
	},
};
