locals {
  repo        = var.image_registry == "" ? "" : "${trimsuffix(var.image_registry, "/")}/"
  secret_name = "${var.release_name}-secrets"
}

resource "kubernetes_namespace_v1" "agentroom" {
  metadata {
    name = var.namespace
    labels = {
      "app.kubernetes.io/part-of" = "agentroom"
      # Pod Security Admission: the chart runs everything non-root with RuntimeDefault seccomp
      "pod-security.kubernetes.io/enforce" = "baseline"
      "pod-security.kubernetes.io/warn"    = "restricted"
    }
  }
}

resource "kubernetes_secret_v1" "agentroom" {
  metadata {
    name      = local.secret_name
    namespace = kubernetes_namespace_v1.agentroom.metadata[0].name
    labels = {
      "app.kubernetes.io/part-of" = "agentroom"
    }
  }

  type = "Opaque"

  data = {
    "gateway-secret"       = var.gateway_secret
    "relay-publish-secret" = var.relay_publish_secret
    "relay-jwt-secret"     = var.relay_jwt_secret
    "secret-key"           = var.secret_key
    "postgres-password"    = var.postgres_password
  }
}

resource "helm_release" "agentroom" {
  name      = var.release_name
  namespace = kubernetes_namespace_v1.agentroom.metadata[0].name
  chart     = "${path.module}/../helm/agentroom"

  # never wait forever on a laptop cluster
  wait    = true
  timeout = 600
  atomic  = false

  values = [yamlencode({
    secrets = {
      existingSecret = kubernetes_secret_v1.agentroom.metadata[0].name
    }
    core = {
      image = { repository = "${local.repo}agentroom-core", tag = var.image_tags.core }
    }
    gateway = {
      image     = { repository = "${local.repo}agentroom-gateway", tag = var.image_tags.gateway }
      ollamaUrl = var.ollama_url
    }
    relay = {
      image = { repository = "${local.repo}agentroom-relay", tag = var.image_tags.relay }
    }
    web = {
      enabled = var.web_enabled
      image   = { repository = "${local.repo}agentroom-web", tag = var.image_tags.web }
    }
    networkPolicy = {
      enabled = var.network_policy_enabled
    }
  })]
}
