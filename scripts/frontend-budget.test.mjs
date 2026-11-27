import { test } from "node:test";
import assert from "node:assert/strict";
import { checkBudgets, isCreativeChunk, staticClosure } from "./frontend-budget.mjs";

test("static closure counts shared dependencies once, excludes optional imports and handles cycles", () => {
    const manifest = {
        app: {
            file: "app.js",
            imports: ["a", "shared"],
            dynamicImports: ["player"],
        },
        a: { file: "a.js", imports: ["shared"] },
        shared: { file: "shared.js", imports: ["app"] },
        player: { file: "player.js", imports: ["shared"] },
    };
    assert.deepEqual(staticClosure(manifest, ["app"]), ["app", "a", "shared"]);
    assert.throws(
        () => staticClosure(manifest, ["missing"]),
        /Missing build chunk/,
    );
});

test("budgets reject both oversized code and small but eagerly loaded optional features", () => {
    const healthy = {
        startup: { bytes: 415_000, gzipBytes: 133_000, names: ["index"] },
        home: { bytes: 680_000, names: ["index", "HomeSection"] },
        largestChunk: { bytes: 415_000 },
    };
    assert.deepEqual(checkBudgets(healthy), []);
    assert.match(
        checkBudgets({
            ...healthy,
            startup: { ...healthy.startup, bytes: 700_000 },
        }).join(),
        /450 KB/,
    );
    assert.match(
        checkBudgets({
            ...healthy,
            home: { ...healthy.home, names: ["SettingsModal"] },
        }).join(),
        /eagerly loaded by Home/,
    );
    assert.match(
        checkBudgets({
            ...healthy,
            startup: { ...healthy.startup, names: ["PlayerModal"] },
        }).join(),
        /eagerly loaded at startup/,
    );
});

test("WebGL scene chunks have their own ceiling and must stay lazy", () => {
    assert.equal(
        isCreativeChunk({ isDynamicEntry: true, src: "src/components/nova/ShaderBackdropScene.tsx" }),
        true,
    );
    assert.equal(isCreativeChunk({ isDynamicEntry: true, src: "src/features/player/PlayerModal.tsx" }), false);
    const base = {
        startup: { bytes: 400_000, gzipBytes: 130_000, names: [] },
        home: { bytes: 700_000, names: [] },
        largestChunk: { bytes: 400_000 },
        largestCreative: { bytes: 1_200_000 },
        creativeNames: ["ShaderBackdropScene"],
    };
    assert.deepEqual(checkBudgets(base), []);
    assert.deepEqual(checkBudgets({ ...base, largestCreative: { bytes: 1_400_000 } }), [
        "A WebGL scene chunk exceeds 1.3 MB.",
    ]);
    assert.deepEqual(
        checkBudgets({ ...base, startup: { ...base.startup, names: ["ShaderBackdropScene"] } }),
        ["ShaderBackdropScene is eagerly loaded at startup."],
    );
});
