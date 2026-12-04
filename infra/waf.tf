# WAF for the ALB. The ALB is created by the load balancer controller, so the ACL is attached
# with an Ingress annotation (ingress.wafAclArn), not from Terraform.

# The k6 load generator reaches the ALB through the NAT gateway, so allow that address.
resource "aws_wafv2_ip_set" "loadgen" {
  name               = "${var.name}-loadgen"
  scope              = "REGIONAL"
  ip_address_version = "IPV4"
  addresses          = [for ip in module.vpc.nat_public_ips : "${ip}/32"]
}

resource "aws_wafv2_web_acl" "alb" {
  name  = "${var.name}-alb"
  scope = "REGIONAL"

  default_action {
    allow {}
  }

  # Checked first: the load generator is never rate limited.
  rule {
    name     = "allow-loadgen"
    priority = 0

    action {
      allow {}
    }

    statement {
      ip_set_reference_statement {
        arn = aws_wafv2_ip_set.loadgen.arn
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "allow-loadgen"
      sampled_requests_enabled   = true
    }
  }

  # Everyone else: more than 300 requests in 60 seconds from one IP is blocked.
  rule {
    name     = "rate-limit-per-ip"
    priority = 1

    action {
      block {}
    }

    statement {
      rate_based_statement {
        limit                 = 300
        evaluation_window_sec = 60
        aggregate_key_type    = "IP"
      }
    }

    visibility_config {
      cloudwatch_metrics_enabled = true
      metric_name                = "rate-limit-per-ip"
      sampled_requests_enabled   = true
    }
  }

  visibility_config {
    cloudwatch_metrics_enabled = true
    metric_name                = "${var.name}-alb"
    sampled_requests_enabled   = true
  }
}

output "waf_acl_arn" {
  value = aws_wafv2_web_acl.alb.arn
}