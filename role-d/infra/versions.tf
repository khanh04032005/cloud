terraform {
  required_version = ">= 1.6.0"

  # Use a separate key from infra/envs/dev; pass bucket/region/key at init.
  backend "s3" {}

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.70"
    }

    random = {
      source  = "hashicorp/random"
      version = "~> 3.6"
    }
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project = "razzia-live-quiz"
      Owner   = "role-d"
    }
  }
}
