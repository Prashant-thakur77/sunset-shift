package com.example.xml;

import javax.xml.bind.annotation.XmlRootElement;

@XmlRootElement(name = "order")
public class Order {
  public String id;
  public int quantity;

  public Order() {}

  public Order(String id, int quantity) {
    this.id = id;
    this.quantity = quantity;
  }
}
