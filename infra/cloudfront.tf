# CloudFront in front of the ALB: a small demo only, kept out of the 1M run.
# The ALB is created by the load balancer controller, so Terraform does not know its address.
# Create the distribution after the ALB exists:
#   terraform -chdir=infra apply -var "alb_hostname=<ALB DNS name>"
variable "alb_hostname" {
  type        = string
  default     = ""
  description = "DNS name of the ALB. Empty = no CloudFront distribution."
}

data "aws_cloudfront_cache_policy" "disabled" {
  name = "Managed-CachingDisabled"
}

data "aws_cloudfront_origin_request_policy" "all_viewer" {
  name = "Managed-AllViewer"
}

resource "aws_cloudfront_distribution" "api" {
  count       = var.alb_hostname == "" ? 0 : 1
  enabled     = true
  comment     = "${var.name} demo"
  price_class = "PriceClass_100"

  origin {
    domain_name = var.alb_hostname
    origin_id   = "alb"

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = "http-only"
      origin_ssl_protocols   = ["TLSv1.2"]
    }
  }

  # An API, not a website: no caching, and every method, header and query string goes through.
  default_cache_behavior {
    target_origin_id         = "alb"
    viewer_protocol_policy   = "redirect-to-https"
    allowed_methods          = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods           = ["GET", "HEAD"]
    cache_policy_id          = data.aws_cloudfront_cache_policy.disabled.id
    origin_request_policy_id = data.aws_cloudfront_origin_request_policy.all_viewer.id
  }

  restrictions {
    geo_restriction {
      restriction_type = "none"
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true
  }
}

output "cloudfront_domain" {
  value = one(aws_cloudfront_distribution.api[*].domain_name)
}