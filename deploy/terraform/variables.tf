variable "kubeconfig_path" {
  description = "Path to the kubeconfig of the target cluster (local kind/k3s)."
  type        = string
  default     = "~/.kube/config"
}

variable "kube_context" {
  description = "kubeconfig context to use (e.g. kind-agentroom or default for k3s). null = current context."
  type        = string
  default     = null
}

variable "namespace" {
  description = "Namespace to create and install AgentRoom into."
  type        = string
  default     = "agentroom"
}

variable "release_name" {
  description = "Helm release name."
  type        = string
  default     = "agentroom"
}

variable "image_registry" {
  description = "Registry prefix for images, e.g. ghcr.io/<owner>. Empty = local images loaded into the cluster (kind load / k3s ctr import)."
  type        = string
  default     = ""
}

variable "image_tags" {
  description = "Image tag per component."
  type = object({
    core    = string
    gateway = string
    relay   = string
    web     = string
  })
  default = {
    core    = "dev"
    gateway = "dev"
    relay   = "dev"
    web     = "dev"
  }
}

variable "ollama_url" {
  description = "URL the gateway uses for Ollama."
  type        = string
  default     = "http://ollama.ollama.svc.cluster.local:11434"
}

variable "network_policy_enabled" {
  description = "Install the default-deny NetworkPolicies (needs a CNI that enforces them)."
  type        = bool
  default     = true
}

variable "web_enabled" {
  description = "Also run the standalone nginx web tier (core serves /app anyway)."
  type        = bool
  default     = false
}

# ---- secrets: pass via TF_VAR_* env vars or an untracked *.auto.tfvars, never commit ----
variable "gateway_secret" {
  description = "Bearer secret core uses to call the gateway."
  type        = string
  sensitive   = true
}

variable "relay_publish_secret" {
  description = "Header secret core uses to publish to the relay."
  type        = string
  sensitive   = true
}

variable "relay_jwt_secret" {
  description = "HS256 key core signs browser WebSocket tokens with; relay verifies."
  type        = string
  sensitive   = true
}

variable "secret_key" {
  description = "AGENTROOM_SECRET_KEY (core JWT + Fernet key derivation)."
  type        = string
  sensitive   = true
}

variable "postgres_password" {
  description = "Password for the in-cluster Postgres (URL-safe characters only)."
  type        = string
  sensitive   = true

  validation {
    condition     = can(regex("^[A-Za-z0-9._~-]{16,}$", var.postgres_password))
    error_message = "postgres_password must be at least 16 URL-safe characters (A-Z a-z 0-9 . _ ~ -)."
  }
}
