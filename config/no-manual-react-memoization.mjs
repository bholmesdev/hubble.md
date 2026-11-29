import { restrictedReactHooks } from "./restricted-react-hooks.mjs";

export default restrictedReactHooks({
	hooks: ["useMemo", "useCallback"],
	messages: {
		hook: "React's {{name}} hook is disabled in application code. Let React Compiler handle memoization.",
		reexport:
			"A wildcard React re-export exposes memoization hooks in application code.",
	},
});
