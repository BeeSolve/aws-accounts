---
"@beesolve/aws-accounts": patch
---

Fix `apply --redeploy-stacksets` and other updates of an existing StackSet. The Lambda started the update and immediately tried to add stack instances, which CloudFormation rejects while the update runs ("Another Operation on StackSet ... is in progress"). The update still went through, but `apply` reported an error and did not record the deployment. Now the update alone is used when every target OU and region already has instances. Instances for new OUs or regions are added after the update has finished. An update that collides with an operation that is still running now fails with a clear message instead of being skipped silently, and a waited-for operation that does not finish in time is reported instead of ignored.
