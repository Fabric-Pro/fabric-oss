import { generatePrototypeProcedure } from "./procedures/generate";
import { getPrototypeRunProcedure } from "./procedures/get-run";
import { listPrototypeRunsProcedure } from "./procedures/list-runs";
import { resolvePrototypeStyleProcedure } from "./procedures/resolve-style";
import { setFabricUiKitProcedure } from "./procedures/set-fabric-ui-kit";

export const prototypesRouter = {
	generate: generatePrototypeProcedure,
	getRun: getPrototypeRunProcedure,
	listRuns: listPrototypeRunsProcedure,
	resolveStyle: resolvePrototypeStyleProcedure,
	setFabricUiKit: setFabricUiKitProcedure,
};
