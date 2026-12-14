import ael
import ael.ref
import ael.impl

skills = ref.component("skills")
core = ref.component("orquesta_core")
policy = ref.component("skill_authorization")
pi = ref.component("pi_adapters")

skill_layer = ael.Component("skills") {
    title = "Deterministic skill discovery"
    statement = "Catalog and rank skill metadata without granting authority."
    forbids = [policy, core, pi]
}
core_layer = ael.Component("orquesta_core") {
    title = "Orquesta state and evidence"
    statement = "Validate intent, revisions and acceptance independently of discovery and Pi."
    forbids = [skills, policy, pi]
    preserves = [ref.invariant("revision_bound_acceptance")]
}
authorization_layer = ael.Component("skill_authorization") {
    title = "Skill authorization"
    statement = "Validate exact skill identity and scope before host activation."
    uses = [skills]
    forbids = [pi]
}
adapter_layer = ael.Component("pi_adapters") {
    title = "Pi integration adapters"
    statement = "Connect authorized skill references and Orquesta state to native Pi tools."
    uses = [skills, core, policy]
    preserves = [ref.invariant("authorized_skill_selection")]
}
cli = ael.Component("skill_cli") {
    title = "Skill discovery CLI"
    statement = "Expose the skill router for local queries."
    uses = [skills]
}

boundary = ael.Decision("separate_discovery_authority_and_host") {
    title = "Separate discovery, authority and host actions"
    statement = "Adapters combine pure policy, retrieval and native host controls."
    rationale = "F2 discovery returns metadata; F3 core is host-independent; F3.1 discovery does not grant execution."
    governs = [skills, core, policy, pi]
}
selection = ael.Invariant("authorized_skill_selection") {
    title = "Fail closed on skill activation"
    statement = "Automatic activation excludes manual-only and disallowed skills; discovery does not grant execution."
    scope = [skills, policy, pi]
}
acceptance = ael.Invariant("revision_bound_acceptance") {
    title = "Require current evidence for verified completion"
    statement = "Only current, matching evidence satisfies acceptance; changing track preserves advisory intent."
    scope = [core, pi]
}

skill_binding = impl.Bind(skills) { owns = [impl.glob("src/skills/**")] }
core_binding = impl.Bind(core) {
    owns = [impl.glob("src/orquesta/state.ts"), impl.glob("src/orquesta/policy.ts"), impl.glob("src/orquesta/types.ts")]
    code = [impl.symbol("evaluateAcceptance", file="src/orquesta/state.ts")]
}
auth_binding = impl.Bind(policy) { owns = [impl.glob("src/orquesta/authorization.ts")] }
pi_binding = impl.Bind(pi) { owns = [impl.glob("src/orquesta/pi-*.ts"), impl.glob("src/orquesta/index.ts")] }
cli_binding = impl.Bind(ref.component("skill_cli")) { owns = [impl.glob("src/cli.ts")] }
selection_tests = impl.Bind(ref.invariant("authorized_skill_selection")) {
    verified_by = [
        impl.file("tests/orquesta-root-skill-adapter.test.ts"),
        impl.file("tests/orquesta-skill-discovery-run.test.mjs"),
        impl.file("tests/orquesta-safety-verification.test.ts"),
        impl.file("tests/orquesta-skill-override.test.ts"),
    ]
}
acceptance_tests = impl.Bind(ref.invariant("revision_bound_acceptance")) {
    verified_by = [impl.file("tests/orquesta-core.test.ts"), impl.file("tests/orquesta-adapter.test.ts")]
}
