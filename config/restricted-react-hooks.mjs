function nameOf(node) {
	if (node.type === "Identifier") return node.name;
	if (node.type === "Literal") return node.value;
	if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
		return node.quasis[0].value.cooked;
	}
}

function isReactLiteral(node) {
	return node.type !== "Identifier" && nameOf(node) === "react";
}

function propertyName(node, computed) {
	if (!computed || node.type !== "Identifier") return nameOf(node);
}

export function restrictedReactHooks({
	hooks,
	messages,
	followNamespaces = false,
}) {
	const restricted = new Set(hooks);
	return {
		meta: { type: "problem", schema: [], messages },
		create(context) {
			const { sourceCode } = context;
			const seen = new Set();

			function checkHook(node, name = nameOf(node)) {
				if (restricted.has(name)) {
					context.report({ node, messageId: "hook", data: { name } });
				}
			}

			function reportReexport(node) {
				context.report({ node, messageId: "reexport" });
			}

			function followBinding(variable) {
				if (!variable || seen.has(variable)) return;
				seen.add(variable);
				for (const { identifier } of variable.references) {
					checkNamespace(identifier);
				}
			}

			function followAlias(node, declaration) {
				const identifier = node.type === "AssignmentPattern" ? node.left : node;
				if (identifier.type !== "Identifier") return;
				followBinding(
					sourceCode
						.getDeclaredVariables(declaration)
						.find((variable) => variable.identifiers.includes(identifier)),
				);
			}

			function checkPattern(pattern, declaration) {
				if (pattern.type !== "ObjectPattern") return;
				for (const property of pattern.properties) {
					if (property.type === "RestElement") {
						if (followNamespaces && declaration) {
							followAlias(property.argument, declaration);
						}
						continue;
					}
					const name = propertyName(property.key, property.computed);
					if (name === undefined) continue;
					checkHook(property.key, name);
					if (followNamespaces && name === "default" && declaration) {
						followAlias(property.value, declaration);
					}
				}
			}

			function isUnshadowed(identifier) {
				for (
					let scope = sourceCode.getScope(identifier);
					scope;
					scope = scope.upper
				) {
					const variable = scope.set.get(identifier.name);
					if (variable) return variable.defs.length === 0;
				}
				return true;
			}

			function isCommonJsExport(node) {
				if (node.type !== "MemberExpression") return false;
				const { object } = node;
				if (object.type === "MemberExpression") return isCommonJsExport(object);
				if (object.type !== "Identifier" || !isUnshadowed(object)) return false;
				return (
					object.name === "exports" ||
					(object.name === "module" &&
						propertyName(node.property, node.computed) === "exports")
				);
			}

			function checkImportCallback(member) {
				const call = member.parent;
				if (call.type !== "CallExpression" || call.callee !== member) return;
				const [callback] = call.arguments;
				if (
					callback?.type !== "ArrowFunctionExpression" &&
					callback?.type !== "FunctionExpression"
				) {
					return;
				}
				const [namespace] = callback.params;
				if (!namespace) return;
				checkPattern(namespace, callback);
				followAlias(namespace, callback);
			}

			function checkNamespace(node) {
				const parent = node.parent;
				if (parent.type === "MemberExpression" && parent.object === node) {
					const name = propertyName(parent.property, parent.computed);
					if (name !== undefined) checkHook(parent.property, name);
					if (followNamespaces && name === "default") checkNamespace(parent);
					if (
						followNamespaces &&
						name === "then" &&
						node.type === "ImportExpression"
					) {
						checkImportCallback(parent);
					}
				}

				if (parent.type === "VariableDeclarator" && parent.init === node) {
					const immutable = parent.parent.kind === "const" ? parent : undefined;
					checkPattern(parent.id, immutable);
					if (followNamespaces && immutable) {
						followAlias(parent.id, immutable);
					}
					if (
						followNamespaces &&
						parent.id.type === "Identifier" &&
						parent.parent.parent.type === "ExportNamedDeclaration"
					) {
						reportReexport(node);
					}
				}

				if (!followNamespaces) return;
				if (parent.type === "AssignmentExpression" && parent.right === node) {
					checkPattern(parent.left);
					if (parent.operator === "=" && isCommonJsExport(parent.left)) {
						reportReexport(node);
					}
				}
				if (
					(parent.type === "ExportDefaultDeclaration" &&
						parent.declaration === node) ||
					(parent.type === "TSExportAssignment" &&
						parent.expression === node) ||
					(parent.type === "ExportSpecifier" &&
						parent.local === node &&
						parent.exportKind !== "type" &&
						parent.parent.exportKind !== "type")
				) {
					reportReexport(node);
				}
				switch (parent.type) {
					case "AwaitExpression":
						if (parent.argument === node) checkNamespace(parent);
						break;
					case "ChainExpression":
					case "TSAsExpression":
					case "TSNonNullExpression":
					case "TSSatisfiesExpression":
					case "TSTypeAssertion":
						if (parent.expression === node) checkNamespace(parent);
						break;
				}
			}

			return {
				ImportDeclaration(node) {
					if (node.source.value !== "react" || node.importKind === "type")
						return;
					for (const binding of sourceCode.getDeclaredVariables(node)) {
						const specifier = binding.defs[0].node;
						if (
							specifier.type === "ImportSpecifier" &&
							nameOf(specifier.imported) !== "default"
						) {
							if (specifier.importKind !== "type")
								checkHook(specifier.imported);
						} else {
							followBinding(binding);
						}
					}
				},
				ExportNamedDeclaration(node) {
					if (node.source?.value !== "react" || node.exportKind === "type") {
						return;
					}
					for (const specifier of node.specifiers) {
						if (specifier.exportKind === "type") continue;
						if (followNamespaces && nameOf(specifier.local) === "default") {
							reportReexport(specifier.local);
						} else {
							checkHook(specifier.local);
						}
					}
				},
				ExportAllDeclaration(node) {
					if (node.source.value === "react" && node.exportKind !== "type") {
						reportReexport(node.source);
					}
				},
				ImportExpression(node) {
					if (followNamespaces && isReactLiteral(node.source)) {
						checkNamespace(node);
					}
				},
				CallExpression(node) {
					if (
						followNamespaces &&
						node.callee.type === "Identifier" &&
						node.callee.name === "require" &&
						node.arguments.length === 1 &&
						isReactLiteral(node.arguments[0]) &&
						isUnshadowed(node.callee)
					) {
						checkNamespace(node);
					}
				},
				TSImportEqualsDeclaration(node) {
					if (
						followNamespaces &&
						node.importKind !== "type" &&
						node.moduleReference.type === "TSExternalModuleReference" &&
						isReactLiteral(node.moduleReference.expression)
					) {
						if (
							node.parent.type === "ExportNamedDeclaration" &&
							node.parent.exportKind !== "type"
						) {
							reportReexport(node.id);
						}
						followAlias(node.id, node);
					}
				},
			};
		},
	};
}
