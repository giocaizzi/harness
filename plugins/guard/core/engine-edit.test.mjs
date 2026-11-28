import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateEdit, evaluateCommand } from "./engine.mjs";
import { rules } from "./rules.mjs";
const fresh = () => ({ reminded: new Set() });
const calm = { load1: 2, freeGb: 100 };
void test("release tooling files hint at releases once; the release rule accepts releases", () => {
    const rule = (path) => evaluateEdit({ path, state: fresh(), rules }).rule;
    for (const path of [
        "release-please-config.json",
        ".release-please-manifest.json",
        ".goreleaser.yaml",
        ".releaserc.json",
        "release.config.mjs",
        ".changeset/brave-cats.md",
        "packages/a/CHANGELOG.md",
        "ios/fastlane/Fastfile",
        ".github/release.yml",
    ])
        assert.equal(rule(path), "release-file", path);
    for (const path of ["docs/release.md", ".github/workflows/release.yml"])
        assert.notEqual(rule(path), "release-file", path);
    assert.equal(evaluateEdit({
        path: "CHANGELOG.md",
        loadedSkills: new Set(["dev-tools:releases"]),
        state: fresh(),
        rules,
    }).rule, undefined);
    const command = "git tag v1.2.3";
    assert.equal(evaluateCommand({ command, state: fresh(), host: calm, rules }).rule, "release");
    assert.equal(evaluateCommand({
        command,
        loadedSkills: new Set(["dev-tools:releases"]),
        state: fresh(),
        host: calm,
        rules,
    }).rule, undefined);
});
void test("an edit to a Terraform, Docker or Kubernetes file hints at its infra skill once", () => {
    const rule = (path) => evaluateEdit({ path, state: fresh(), rules }).rule;
    for (const path of [
        "infra/main.tf",
        "env/prod.tfvars",
        "tests/net.tftest.hcl",
        ".terraform.lock.hcl",
        "C:\\r\\infra\\main.tf",
    ])
        assert.equal(rule(path), "terraform-file", path);
    for (const path of [
        "Dockerfile",
        "svc/Dockerfile.dev",
        "web.dockerfile",
        ".dockerignore",
        "compose.yaml",
        "docker-compose.prod.yml",
        "C:\\r\\svc\\Dockerfile",
    ])
        assert.equal(rule(path), "docker-file", path);
    for (const path of [
        "chart/Chart.yaml",
        "deploy/overlays/dev/kustomization.yaml",
        "charts/app/values-prod.yaml",
        "charts/app/templates/deploy.yaml",
        "config/rbac/role.yaml",
        "C:\\r\\chart\\Chart.yaml",
    ])
        assert.equal(rule(path), "k8s-file", path);
    for (const path of ["src/main.ts", "docs/compose-notes.md", "values.yaml"])
        assert.equal(rule(path), path === "docs/compose-notes.md" ? "docs" : undefined, path);
    assert.equal(rule("config/default/openapi.yaml"), "openapi");
    assert.equal(evaluateEdit({
        path: "main.tf",
        loadedSkills: new Set(["infra:terraform"]),
        state: fresh(),
        rules,
    }).rule, undefined);
    const state = fresh();
    assert.equal(evaluateEdit({ path: "a.tf", state, rules }).rule, "terraform-file");
    assert.equal(evaluateEdit({ path: "b.tf", state, rules }).rule, undefined);
});
void test("an edit to an ADR, migration, contract, architecture config or domain file hints at its foundations skill once", () => {
    const rule = (path) => evaluateEdit({ path, state: fresh(), rules }).rule;
    assert.equal(rule("docs/adr/0003-queue.md"), "adr");
    assert.equal(rule("C:\\r\\docs\\adr\\0001.md"), "adr");
    assert.equal(rule("docs/guard.md"), "docs");
    assert.equal(rule("internal/orders/domain/order.go"), "domain");
    assert.equal(rule("src/domainx/a.py"), undefined);
    assert.equal(rule("api/openapi.yaml"), "openapi");
    assert.equal(rule("proto/orders/v1/orders.proto"), "openapi");
    assert.equal(rule("alembic/versions/1a2b_add_currency.py"), "migration-file");
    assert.equal(rule("/r/.importlinter"), "arch-config");
    const state = fresh();
    assert.equal(evaluateEdit({ path: "docs/adr/1.md", state, rules }).rule, "adr");
    assert.equal(evaluateEdit({ path: "docs/adr/2.md", state, rules }).rule, undefined);
    assert.equal(evaluateEdit({
        path: "docs/adr/1.md",
        loadedSkills: new Set(["foundations:system-design"]),
        state: fresh(),
        rules,
    }).rule, undefined);
});
void test("an edit under docs/ or to README/AGENTS hints at docs-sync once", () => {
    const state = fresh();
    assert.equal(evaluateEdit({ path: "/r/docs/guard.md", state, rules }).rule, "docs");
    assert.equal(evaluateEdit({ path: "/r/README.md", state, rules }).rule, undefined); // once
    assert.equal(evaluateEdit({ path: "C:\\r\\AGENTS.md", state: fresh(), rules }).rule, "docs");
    assert.equal(evaluateEdit({ path: "/r/src/docs.ts", state: fresh(), rules }).rule, undefined);
    assert.equal(evaluateEdit({
        path: "/r/docs/x.md",
        loadedSkills: new Set(["dev-tools:docs-sync"]),
        state: fresh(),
        rules,
    }).rule, undefined);
});
