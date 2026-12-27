// The caller owns the application secret, project selection, user interface
// and authenticated turn. No provider, model tools or arbitrary file paths.
import { connectProject, ProjectError } from "@context-attachment-manager/sdk"

export async function readApprovedLog(options, turnId, waitForApproval) {
  const project = await connectProject(options)
  try {
    const turn = project.turn(turnId)
    let catalog
    try {
      catalog = await turn.list({ kind: "log" })
    } catch (error) {
      if (!(error instanceof ProjectError) || error.code !== "access") throw error
      // Display this fingerprint only in the trusted host UI. The owner
      // compares it in CAM, grants access and shares the relevant version.
      await waitForApproval(project.fingerprint)
      catalog = await turn.list({ kind: "log" })
    }
    const approved = catalog.decisions.find(choice => choice.slot === "reference")
    if (!approved) return null
    let version = catalog.versions.find(item => item.id === approved.id)
    while (!version && catalog.next !== null) {
      catalog = await turn.list({ kind: "log", offset: catalog.next })
      version = catalog.versions.find(item => item.id === approved.id)
    }
    if (!version?.readable) return null
    // An omitted range respects any line restriction selected by the owner.
    return await turn.read(version.id)
  } finally {
    await project.close()
  }
}
