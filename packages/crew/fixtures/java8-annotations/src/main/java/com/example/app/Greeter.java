package com.example.app;

import javax.annotation.PostConstruct;

/** Starts itself: no server calls the PostConstruct method, the application does. */
public class Greeter {
  private String greeting;

  @PostConstruct
  public void init() {
    greeting = "hello";
  }

  public String greet(String name) {
    return greeting + ", " + name;
  }

  public static void main(String[] args) {
    Greeter greeter = new Greeter();
    greeter.init();
    System.out.println(greeter.greet(args.length > 0 ? args[0] : "world"));
  }
}
