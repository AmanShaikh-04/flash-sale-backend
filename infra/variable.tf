variable "region" {
  type    = string
  default = "ap-south-1"
}

variable "name" {
  type    = string
  default = "flash-sale"
}

variable "vpc_cidr" {
  type    = string
  default = "10.0.0.0/16"
}

variable "kubernetes_version" {
  type    = string
  default = "1.36"
}

variable "node_instance_type" {
  type    = string
  default = "c7i-flex.large" # free-tier eligible, 2 vCPUs, 4 GB
}

variable "app_node_count" {
  type    = number
  default = 2
}

variable "loadgen_node_count" {
  type    = number
  default = 1
}