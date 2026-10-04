import { workerTestConfig } from "./vitest.shared.ts";

export default workerTestConfig(["tests/certification/**/*.certification.test.ts"]);
