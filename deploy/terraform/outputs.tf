output "namespace" {
  description = "Namespace AgentRoom runs in."
  value       = kubernetes_namespace_v1.agentroom.metadata[0].name
}

output "release" {
  description = "Helm release name and status."
  value = {
    name    = helm_release.agentroom.name
    status  = helm_release.agentroom.status
    version = helm_release.agentroom.version
  }
}

output "port_forward" {
  description = "Open the console on 127.0.0.1 only."
  value       = "kubectl -n ${kubernetes_namespace_v1.agentroom.metadata[0].name} port-forward svc/${var.release_name}-core 8400:8400"
}
